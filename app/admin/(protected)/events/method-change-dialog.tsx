"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { METHOD_INFO } from "@/lib/admin-events/registration";
import type { RegistrationMethod } from "@/lib/events/registration";

/** A change of method and the people who registered in ESSQU before it. */
export type MethodChange = {
  from: RegistrationMethod;
  to: RegistrationMethod;
  confirmed: number;
  waitlisted: number;
  pending: number;
};

const AFTER: Record<RegistrationMethod, string> = {
  internal:
    "The event's ESSQU form takes registrations again, with the questions, capacity and waitlist it has. People who registered elsewhere in the meantime are not added to it.",
  external:
    "New people register through your link. ESSQU does not see them, so they are not in this event's registrations, capacity, waitlist or emails.",
  email:
    "New people write to your address. ESSQU does not see them, so they are not in this event's registrations, capacity, waitlist or emails.",
  none: "The event page says that no registration is needed.",
};

/**
 * Asked before an event that already has registrations changes how people register (ADR 0053). The
 * server refuses the change until it is confirmed, with the counts it holds at that moment.
 */
export function MethodChangeDialog({
  change,
  onCancel,
  onConfirm,
}: {
  change: MethodChange;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const total = change.confirmed + change.waitlisted + change.pending;
  const parts = [
    change.confirmed ? `${change.confirmed} confirmed` : "",
    change.waitlisted ? `${change.waitlisted} on the waitlist` : "",
    change.pending ? `${change.pending} waiting for review` : "",
  ].filter(Boolean);
  return (
    <Dialog open onOpenChange={(open) => (open ? null : onCancel())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Change how people register?</DialogTitle>
          <DialogDescription>
            {`${total} ${total === 1 ? "person has" : "people have"} registered in ESSQU (${parts.join(", ")}). Registration changes from “${METHOD_INFO[change.from].label}” to “${METHOD_INFO[change.to].label}”.`}
          </DialogDescription>
        </DialogHeader>
        <dl className="grid gap-3 rounded-md border p-3 text-sm">
          <div className="grid gap-1">
            <dt className="text-xs text-muted-foreground">Kept as they are</dt>
            <dd>
              Every registration and its answers, the waitlist, attendance,
              certificates, and the event&apos;s form with its questions.
            </dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-xs text-muted-foreground">From now on</dt>
            <dd>{AFTER[change.to]}</dd>
          </div>
          <div className="grid gap-1">
            <dt className="text-xs text-muted-foreground">Not done for you</dt>
            <dd>
              Nobody is emailed about this change. You can change the method
              back at any time.
            </dd>
          </div>
        </dl>
        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={onCancel}>
            Back to editing
          </Button>
          <Button type="button" onClick={onConfirm}>
            Change and save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
