"use server";

import { revalidatePath } from "next/cache";
import { getManagerContext } from "@/lib/auth/manager";
import {
  addParticipant,
  promoteWaitlist,
} from "@/lib/admin-registrations/server";
import { isUuid } from "@/lib/admin-registrations/types";
import { scheduleAutomaticCertificates } from "@/lib/certificates/schedule";
import { scheduleEmailDispatch } from "@/lib/email/dispatch";

export async function promoteWaitlistAction(
  _previous: unknown,
  form: FormData
) {
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return { code: "AUTH_REQUIRED" };
  const eventId = form.get("eventId");
  const registrationId = form.get("registrationId");
  if (
    typeof eventId !== "string" ||
    typeof registrationId !== "string" ||
    !isUuid(eventId) ||
    !isUuid(registrationId)
  )
    return { code: "VALIDATION_ERROR" };
  try {
    const result = await promoteWaitlist(
      manager.userId,
      eventId,
      registrationId
    );
    if (result.code === "SUCCESS") {
      // A "promoted from the waitlist" email may have been queued (ADR 0042).
      scheduleEmailDispatch();
      // So may a certificate, when the event's form issues on acceptance (ADR 0047).
      scheduleAutomaticCertificates();
      revalidatePath(`/admin/events/${eventId}/registrations`);
    }
    return result;
  } catch {
    return { code: "SERVER_ERROR" };
  }
}

export type AddParticipantResult = {
  code: string;
  fields?: Partial<Record<"name" | "email" | "attended", string>>;
  message?: string;
  memberLinked?: boolean;
};

const PARTICIPANT_MESSAGES = {
  nameRequired: "Enter the participant's name.",
  nameTooLong: "Shorten the name to 200 characters or fewer.",
  nameInvalid: "Remove line breaks and control characters from the name.",
  emailRequired: "Enter the participant's email address.",
  emailInvalid: "Enter a valid email address, for example name@example.com.",
  alreadyRegistered:
    "This email already has a registration for this event. Find it in the Confirmed or Waitlisted list.",
};

/**
 * Adds a participant to a published event that has already started (ADR 0049): public
 * registration is closed then, so organizers record who took part. Needs registrations.manage in
 * the event's committee, and attendance.record to mark the person as attended (checked again by
 * the routine). No automatic email; an attended participant may receive an automatic certificate.
 */
export async function addParticipantAction(
  _previous: unknown,
  form: FormData
): Promise<AddParticipantResult> {
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return { code: "AUTH_REQUIRED" };
  const eventId = form.get("eventId");
  const name = form.get("name");
  const email = form.get("email");
  if (
    typeof eventId !== "string" ||
    !isUuid(eventId) ||
    typeof name !== "string" ||
    typeof email !== "string" ||
    ["eventId", "name", "email", "attended"].some(
      (key) => form.getAll(key).length > 1
    )
  )
    return { code: "VALIDATION_ERROR" };
  const attended = form.get("attended") === "yes";
  const fields: AddParticipantResult["fields"] = {};
  const trimmedName = name.trim();
  const trimmedEmail = email.trim();
  if (!trimmedName) fields.name = PARTICIPANT_MESSAGES.nameRequired;
  else if (trimmedName.length > 200)
    fields.name = PARTICIPANT_MESSAGES.nameTooLong;
  else if (
    [...trimmedName].some(
      (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127
    )
  )
    fields.name = PARTICIPANT_MESSAGES.nameInvalid;
  if (!trimmedEmail) fields.email = PARTICIPANT_MESSAGES.emailRequired;
  else if (
    trimmedEmail.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)
  )
    fields.email = PARTICIPANT_MESSAGES.emailInvalid;
  if (Object.keys(fields).length) return { code: "VALIDATION_ERROR", fields };
  let result;
  try {
    result = await addParticipant(manager.userId, eventId, {
      name: trimmedName,
      email: trimmedEmail,
      attended,
    });
  } catch {
    return { code: "SERVER_ERROR" };
  }
  if (result.code === "SUCCESS") {
    // An attended participant may earn an automatic certificate (ADR 0047).
    if (attended) scheduleAutomaticCertificates();
    revalidatePath(`/admin/events/${eventId}/registrations`);
    revalidatePath(`/admin/events/${eventId}`);
    return { code: "SUCCESS", memberLinked: result.memberLinked ?? false };
  }
  if (result.code === "ALREADY_REGISTERED")
    return {
      code: result.code,
      fields: { email: PARTICIPANT_MESSAGES.alreadyRegistered },
    };
  if (result.code === "VALIDATION_ERROR" && result.field === "name")
    return {
      code: result.code,
      fields: { name: PARTICIPANT_MESSAGES.nameInvalid },
    };
  if (result.code === "VALIDATION_ERROR" && result.field === "email")
    return {
      code: result.code,
      fields: { email: PARTICIPANT_MESSAGES.emailInvalid },
    };
  if (result.code === "EVENT_FULL")
    return {
      code: result.code,
      message: `The event is at its capacity of ${result.capacity ?? "its limit"} confirmed participants. Raise the capacity on the Details tab, then add the participant.`,
    };
  if (result.code === "FORBIDDEN")
    return {
      code: result.code,
      fields: {
        attended:
          'You can add participants but not record attendance. Clear "Attended", or ask someone with attendance permission.',
      },
    };
  if (result.code === "INVALID_TRANSITION")
    return {
      code: result.code,
      message:
        result.reason === "not_started"
          ? "This event has not started yet: people register through its registration form."
          : result.reason === "archived"
            ? "This event is archived. Restore it from the Lifecycle tab first."
            : "Publish the event first: participants can be added to published events that have taken place.",
    };
  return { code: result.code };
}
