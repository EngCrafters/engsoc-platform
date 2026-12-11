"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { UserPlus } from "lucide-react";
import { addParticipantAction, type AddParticipantResult } from "./actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FormField, FormMessage } from "@/components/ui/form-field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { adminErrorMessage } from "@/lib/admin-errors";

/**
 * Adds someone who took part in a past event (ADR 0049): public registration closed when the event
 * started, so organizers record participants here, optionally as attended. No email is sent.
 */
export function AddParticipantDialog({
  eventId,
  canRecordAttendance,
}: {
  eventId: string;
  canRecordAttendance: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const failed = useRef(false);
  const [state, action, pending] = useActionState<
    AddParticipantResult | null,
    FormData
  >(async (previous, form) => {
    const result = await addParticipantAction(previous, form);
    // A refused entry keeps what was typed (React resets a form after its action).
    failed.current = result.code !== "SUCCESS";
    return result;
  }, null);
  const fields = state?.fields ?? {};

  useEffect(() => {
    if (state?.code !== "SUCCESS") {
      const first = (["name", "email", "attended"] as const).find(
        (field) => state?.fields?.[field]
      );
      if (first) document.getElementById(`participant-${first}`)?.focus();
      return;
    }
    toast.success("Participant added", {
      description: state.memberLinked
        ? "Linked to the member account with this email. No email was sent."
        : "No email was sent.",
    });
    formRef.current?.reset();
    router.refresh();
    // Another participant is often next: the dialog stays open, ready for them.
    document.getElementById("participant-name")?.focus();
  }, [state, router]);

  const general =
    state && state.code !== "SUCCESS" && !state.fields
      ? (state.message ?? adminErrorMessage(state.code))
      : null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <UserPlus aria-hidden="true" data-icon="inline-start" />
          Add participant
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a participant</DialogTitle>
          <DialogDescription>
            This event has taken place, so public registration is closed. Record
            someone who took part: they are added as confirmed, and a member
            account with the same email is linked. No email is sent.
          </DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          action={action}
          onResetCapture={(reset) => {
            if (failed.current) reset.preventDefault();
          }}
          noValidate
          className="flex flex-col gap-4"
        >
          <input type="hidden" name="eventId" value={eventId} />
          <FormField
            htmlFor="participant-name"
            label="Full name"
            required
            error={fields.name}
          >
            <Input
              id="participant-name"
              name="name"
              dir="auto"
              autoComplete="off"
              maxLength={200}
              required
              aria-invalid={fields.name ? true : undefined}
              aria-describedby={
                fields.name ? "participant-name-error" : undefined
              }
            />
          </FormField>
          <FormField
            htmlFor="participant-email"
            label="Email"
            required
            error={fields.email}
          >
            <Input
              id="participant-email"
              name="email"
              type="email"
              dir="ltr"
              autoComplete="off"
              maxLength={254}
              required
              aria-invalid={fields.email ? true : undefined}
              aria-describedby={
                fields.email ? "participant-email-error" : undefined
              }
            />
          </FormField>
          <div className="grid gap-1.5">
            <label className="flex items-center gap-2 text-sm">
              <input
                id="participant-attended"
                type="checkbox"
                name="attended"
                value="yes"
                defaultChecked={canRecordAttendance}
                disabled={!canRecordAttendance}
                className="size-4"
                aria-describedby={
                  fields.attended
                    ? "participant-attended-error"
                    : "participant-attended-hint"
                }
              />
              Attended
            </label>
            {fields.attended ? (
              <FormMessage id="participant-attended-error">
                {fields.attended}
              </FormMessage>
            ) : (
              <p
                id="participant-attended-hint"
                className="text-xs text-muted-foreground"
              >
                {canRecordAttendance
                  ? "Recorded as a manual check-in verified by you. An attendance certificate follows when the event's form issues them automatically."
                  : "Recording attendance needs the attendance permission; the participant is added as registered."}
              </p>
            )}
          </div>
          {general ? (
            <Alert variant="destructive">
              <AlertDescription>{general}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
            >
              Done
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <UserPlus aria-hidden="true" data-icon="inline-start" />
              )}
              {pending ? "Adding…" : "Add participant"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
