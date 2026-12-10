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
import { isUuid } from "@/lib/admin-events/types";
import { sendCommAction } from "@/components/admin/event-comms/actions";
import {
  prepareCover,
  uploadCover,
  removeCover,
} from "@/lib/event-management/images";
import { ImageError } from "@/lib/images/optimize";
import { encodeReport, type OptimizationReport } from "@/lib/images/profiles";

function one(form: FormData, key: string) {
  const values = form.getAll(key);
  return values.length === 1 && typeof values[0] === "string"
    ? values[0]
    : null;
}

function muscatIso(value: string | null) {
  return value && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)
    ? `${value}:00+04:00`
    : value;
}

export async function saveEventAction(form: FormData) {
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return { code: "AUTH_REQUIRED" };
  if (
    [
      "eventId",
      "committeeId",
      "revision",
      "title",
      "description",
      "eventDate",
      "location",
      "capacity",
      "phoneRequired",
      "cover",
      "removeCover",
      "notify",
    ].some((key) => form.getAll(key).length > 1)
  )
    return { code: "VALIDATION_ERROR" };
  const id = one(form, "eventId");
  const committeeId = one(form, "committeeId");
  const revisionValue = one(form, "revision");
  const revision = Number(revisionValue);
  const title = one(form, "title");
  const description = one(form, "description");
  const eventDate = muscatIso(one(form, "eventDate"));
  const location = one(form, "location");
  const capacityValue = one(form, "capacity");
  const capacity = capacityValue ? Number(capacityValue) : null;
  const edit = form.has("eventId");
  const phoneSetting = one(form, "phoneRequired");
  let phoneRequired = phoneSetting === "required";
  if (phoneSetting !== null && !["optional", "required"].includes(phoneSetting))
    return { code: "VALIDATION_ERROR" };
  if (
    (edit && id === null) ||
    !title ||
    description === null ||
    !eventDate ||
    location === null ||
    (edit
      ? form.has("committeeId") ||
        revisionValue === null ||
        !Number.isSafeInteger(revision) ||
        revision < 1
      : committeeId === null || form.has("revision")) ||
    (id !== null && !isUuid(id)) ||
    (committeeId !== null && !isUuid(committeeId)) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+04:00$/.test(eventDate) ||
    Number.isNaN(Date.parse(eventDate)) ||
    title.trim().length > 200 ||
    description.length > 10_000 ||
    location.length > 500 ||
    (capacityValue !== null &&
      capacityValue !== "" &&
      (!Number.isSafeInteger(capacity) || capacity! < 1))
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
        title,
        description,
        eventDate,
        location,
        capacity,
        key,
        phoneRequired,
      ]
    : [
        manager.userId,
        committeeId,
        title,
        description,
        eventDate,
        location,
        capacity,
        key,
        phoneRequired,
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
  const moved = Date.parse(previous.eventDate) !== Date.parse(eventDate);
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
