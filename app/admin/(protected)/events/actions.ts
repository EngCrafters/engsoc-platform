"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getManagerContext } from "@/lib/auth/manager";
import { can, canAny } from "@/lib/auth/permissions";
import {
  writeAdminEvent,
  getAdminEvent,
  writeLifecycleEvent,
  type LifecycleOperation,
} from "@/lib/admin-events/server";
import { instantFor } from "@/lib/admin-events/draft";
import { isUuid } from "@/lib/admin-events/types";
import {
  eventProblemMessage,
  validateEventDetails,
  type EventFieldErrors,
} from "@/lib/admin-events/validation";
import { sendCommAction } from "@/components/admin/event-comms/actions";
import {
  prepareCover,
  uploadCover,
  removeCover,
} from "@/lib/event-management/images";
import { ImageError } from "@/lib/images/optimize";
import type {
  EventContent,
  RegistrationSettings,
} from "@/lib/event-management/server";
import {
  checkRegistrationEmail,
  checkRegistrationUrl,
  type RegistrationMethod,
} from "@/lib/events/registration";
import { encodeReport, type OptimizationReport } from "@/lib/images/profiles";

function one(form: FormData, key: string) {
  const values = form.getAll(key);
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

/** What a save answers: `fields` names each field to correct (ADR 0049). */
export type SaveEventResult = {
  code: string;
  fields?: EventFieldErrors;
  eventId?: string;
  revision?: number;
  notices?: number;
  image?: OptimizationReport;
  notification?: ChangeNotification | null;
  /** ADR 0051: a started event moved to a future start kept its registration closed. */
  registrationKeptClosed?: boolean;
  /** ADR 0053: the event page shows another way to register from now on. */
  registrationMethodChanged?: boolean;
  /** ADR 0053: with METHOD_CHANGE_UNCONFIRMED, the change to confirm and who registered here. */
  from?: RegistrationMethod;
  to?: RegistrationMethod;
  registrations?: number;
  confirmed?: number;
  waitlisted?: number;
  pending?: number;
};

/** An Asia/Muscat wall-clock value as an instant; empty is none. */
const instant = (value: string) =>
  value.trim() ? `${value.trim()}:00+04:00` : null;

/**
 * The registration settings the form sent (ADR 0053), or null for an older form, which keeps them.
 * Only the chosen method's own link or address is sent, so the others stay as they were; the dates
 * arrive only when they were changed.
 */
function registrationSettings(form: FormData): RegistrationSettings | null {
  const method = one(form, "registrationMethod");
  if (method === null) return null;
  const url = checkRegistrationUrl(one(form, "registrationUrl") ?? "");
  const email = checkRegistrationEmail(one(form, "registrationEmail") ?? "");
  const opensAt = one(form, "registrationOpensAt");
  const closesAt = one(form, "registrationClosesAt");
  return {
    method: method as RegistrationMethod,
    ...(method === "external" && "url" in url ? { url: url.url } : {}),
    ...(method === "email" && "email" in email ? { email: email.email } : {}),
    ...(method !== "none" && opensAt !== null
      ? { opensAt: instant(opensAt) }
      : {}),
    ...(method !== "none" && closesAt !== null
      ? { closesAt: instant(closesAt) }
      : {}),
    ...(one(form, "registrationAcknowledged") === "yes"
      ? { acknowledged: true }
      : {}),
  };
}

export async function saveEventAction(
  form: FormData
): Promise<SaveEventResult> {
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return { code: "AUTH_REQUIRED" };
  if (
    [
      "eventId",
      "committeeId",
      "revision",
      "titleEn",
      "titleAr",
      "descriptionEn",
      "descriptionAr",
      "eventDate",
      "endsAt",
      "location",
      "capacity",
      "phoneRequired",
      "cover",
      "removeCover",
      "notify",
      "registrationMethod",
      "registrationUrl",
      "registrationEmail",
      "registrationOpensAt",
      "registrationClosesAt",
      "registrationAcknowledged",
    ].some((key) => form.getAll(key).length > 1)
  )
    return { code: "VALIDATION_ERROR" };
  const id = one(form, "eventId");
  const committeeId = one(form, "committeeId");
  const revisionValue = one(form, "revision");
  const revision = Number(revisionValue);
  // ADR 0050: each language is its own field; at least one title is checked below.
  const titleEn = one(form, "titleEn");
  const titleAr = one(form, "titleAr");
  const descriptionEn = one(form, "descriptionEn");
  const descriptionAr = one(form, "descriptionAr");
  const localDate = one(form, "eventDate");
  // ADR 0051: the optional end; an older form without the field means "no end".
  const localEnd = (one(form, "endsAt") ?? "").trim();
  const location = one(form, "location");
  const capacityValue = one(form, "capacity");
  const edit = form.has("eventId");
  const phoneSetting = one(form, "phoneRequired");
  let phoneRequired = phoneSetting === "required";
  // A request the dashboard never sends (missing keys, forged ids, a stale revision) is refused as
  // a whole; what a person typed is checked field by field below (ADR 0049).
  if (
    (phoneSetting !== null &&
      !["optional", "required"].includes(phoneSetting)) ||
    (edit && id === null) ||
    titleEn === null ||
    titleAr === null ||
    descriptionEn === null ||
    descriptionAr === null ||
    localDate === null ||
    location === null ||
    (edit
      ? form.has("committeeId") ||
        revisionValue === null ||
        !Number.isSafeInteger(revision) ||
        revision < 1
      : committeeId === null || form.has("revision")) ||
    (id !== null && !isUuid(id)) ||
    (committeeId !== null && !isUuid(committeeId))
  )
    return { code: "VALIDATION_ERROR" };
  let oldKey: string | null = null;
  let previous: Awaited<ReturnType<typeof getAdminEvent>> = null;
  if (id) {
    try {
      previous = await getAdminEvent(manager.userId, id);
      if (!previous) return { code: "NOT_FOUND" };
      oldKey = previous.coverImageKey ?? null;
      if (phoneSetting === null)
        phoneRequired = previous.phoneRequired ?? false;
    } catch {
      return { code: "SERVER_ERROR" };
    }
  } else if (
    !committeeId ||
    !can(manager, "events.create", committeeId) ||
    !manager.allCommittees.some((c) => c.id === committeeId && !c.archived)
  )
    return { code: "NOT_FOUND" };
  // Any date from 1980 to 2100: a past date records an event that already took place.
  const fields = validateEventDetails({
    titleEn,
    titleAr,
    descriptionEn,
    descriptionAr,
    eventDate: localDate,
    endsAt: localEnd,
    location,
    capacity: capacityValue,
    needsDescription: Boolean(previous && previous.status !== "draft"),
    confirmed: previous?.confirmedCount ?? 0,
    ...(form.has("registrationMethod")
      ? {
          registration: {
            method: one(form, "registrationMethod") ?? "",
            url: one(form, "registrationUrl"),
            email: one(form, "registrationEmail"),
            opensAt: one(form, "registrationOpensAt"),
            closesAt: one(form, "registrationClosesAt"),
          },
        }
      : {}),
  });
  if (Object.keys(fields).length) return { code: "VALIDATION_ERROR", fields };
  // The form writes Asia/Muscat wall-clock time; the database stores the instant.
  const eventDate = instantFor(localDate, previous?.eventDate);
  const endsAt = localEnd.trim()
    ? instantFor(localEnd.trim(), previous?.endsAt)
    : null;
  const registration = registrationSettings(form);
  const capacity = capacityValue === null ? null : Number(capacityValue);
  const content: EventContent = {
    titleEn: titleEn.trim() || null,
    titleAr: titleAr.trim() || null,
    descriptionEn: descriptionEn.trim() || null,
    descriptionAr: descriptionAr.trim() || null,
  };
  const cover = form.get("cover");
  let uploadedKey: string | null = null;
  let image: OptimizationReport | null = null;
  if (cover instanceof File && cover.size) {
    // The shared image pipeline (ADR 0044): validated, optimized and stored with its copies.
    let prepared;
    try {
      prepared = await prepareCover(cover);
    } catch (error) {
      return {
        code:
          error instanceof ImageError ? "INVALID_IMAGE" : "IMAGE_UPLOAD_FAILED",
      };
    }
    try {
      const uploaded = await uploadCover(prepared);
      uploadedKey = uploaded.key;
      image = uploaded.report;
    } catch {
      return { code: "IMAGE_UPLOAD_FAILED" };
    }
  } else if (cover && !(cover instanceof File))
    return { code: "INVALID_IMAGE" };
  const key =
    uploadedKey ?? (one(form, "removeCover") === "yes" ? null : oldKey);
  const values = id
    ? [
        manager.userId,
        id,
        revision,
        content,
        eventDate,
        location,
        capacity,
        key,
        phoneRequired,
        endsAt,
        registration,
      ]
    : [
        manager.userId,
        committeeId,
        content,
        eventDate,
        location,
        capacity,
        key,
        phoneRequired,
        endsAt,
        registration,
      ];
  let result;
  try {
    result = await writeAdminEvent(id ? "edit_event" : "create_event", values);
  } catch {
    // A transport error may follow a committed save. Retain the uploaded object
    // until reconciliation; deleting it here could break a successfully saved event.
    return { code: "SERVER_ERROR" };
  }
  if (result.code !== "SUCCESS" && uploadedKey) await removeCover(uploadedKey);
  // The database names the field it refused (migration 0060): say what to correct there.
  const problem = eventProblemMessage(result);
  if (problem)
    return {
      code: "VALIDATION_ERROR",
      fields: { [problem.field]: problem.message },
    };
  if (result.code === "SUCCESS" && oldKey && oldKey !== key)
    await removeCover(oldKey);
  if (result.code === "SUCCESS" && !id && result.eventId)
    redirect(
      `/admin/events/${result.eventId}${image ? `?image=${encodeReport(image)}` : ""}`
    );
  if (result.code !== "SUCCESS" || !id || !previous)
    return image && result.code === "SUCCESS" ? { ...result, image } : result;
  revalidatePath(`/admin/events/${id}`);
  // ADR 0042: a new date or location is saved first; then, only if the organizer chose to, the
  // notice is queued through event communications. A notice that cannot be queued never undoes
  // the save, and the result says exactly what happened.
  const notify = one(form, "notify");
  // A new start or end is a new date for the notice (ADR 0042, 0051).
  const moved =
    Date.parse(previous.eventDate) !== Date.parse(eventDate) ||
    (previous.endsAt ? Date.parse(previous.endsAt) : null) !==
      (endsAt ? Date.parse(endsAt) : null);
  const relocated = (previous.location ?? "") !== location.trim();
  return {
    ...result,
    ...(image ? { image } : {}),
    notification: await notifyParticipants(id, notify, moved, relocated),
  };
}

export type ChangeNotification = {
  code: string;
  message?: string;
  recipients?: number;
  excluded?: number;
};

async function notifyParticipants(
  eventId: string,
  notify: string | null,
  moved: boolean,
  relocated: boolean
): Promise<ChangeNotification | null> {
  if (!notify || (!moved && !relocated)) return null;
  if (notify === "skip") return { code: "SKIPPED" };
  let spec: Record<string, unknown>;
  try {
    spec = JSON.parse(notify);
  } catch {
    return { code: "VALIDATION_ERROR", message: "The notice was malformed." };
  }
  if (
    !spec ||
    typeof spec !== "object" ||
    !(
      (spec.kind === "date_changed" && moved) ||
      (spec.kind === "location_changed" && relocated)
    )
  )
    return {
      code: "VALIDATION_ERROR",
      message: "The notice does not match what changed.",
    };
  const sent = await sendCommAction(eventId, {
    ...spec,
    draft: false,
    sendAfter: null,
    draftId: null,
  });
  return {
    code: sent.code,
    message: sent.message,
    recipients:
      typeof sent.recipients === "number" ? sent.recipients : undefined,
    excluded: typeof sent.excluded === "number" ? sent.excluded : undefined,
  };
}

const lifecycleOperations = new Set<LifecycleOperation>([
  "flag_review",
  "unflag_review",
  "approve_event",
  "reject_review",
  "publish_event",
  "hold_event_full",
  "reopen_event",
  "archive_event",
  "restore_event",
]);

export async function lifecycleEventAction(_previous: unknown, form: FormData) {
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return { code: "AUTH_REQUIRED" };
  const operation = one(form, "operation");
  // Approval needs events.approve; the routine checks it for the event's committee.
  if (
    (operation === "approve_event" || operation === "reject_review") &&
    !canAny(manager, "events.approve")
  )
    return { code: "GLOBAL_ACCESS_REQUIRED" };
  const eventId = one(form, "eventId");
  const revision = Number(one(form, "revision"));
  const note = one(form, "note");
  if (
    !operation ||
    !lifecycleOperations.has(operation as LifecycleOperation) ||
    !eventId ||
    !isUuid(eventId) ||
    !Number.isSafeInteger(revision) ||
    (operation === "reject_review" && (note === null || note.length > 200))
  )
    return { code: "VALIDATION_ERROR" };
  let result;
  try {
    result =
      operation === "reject_review"
        ? await writeLifecycleEvent(
            "reject_review",
            manager.userId,
            eventId,
            revision,
            note
          )
        : await writeLifecycleEvent(
            operation as LifecycleOperation,
            manager.userId,
            eventId,
            revision
          );
  } catch {
    return { code: "SERVER_ERROR" };
  }
  if (result.code === "SUCCESS") {
    revalidatePath(`/admin/events/${eventId}`);
    revalidatePath("/admin/events");
  }
  return result;
}
