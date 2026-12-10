"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { RegistrationStatus } from "@/lib/forms/types";
import { promoteAction, reviewAction } from "../../../actions";

/** Accept, reject, promote or mark one response completed, as its status allows. */
export function ReviewButtons({
  formId,
  registration,
  status,
  completed,
}: {
  formId: string;
  registration: string;
  status: RegistrationStatus;
  completed: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const run = (job: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const result = await job();
      if (!result.ok) return void toast.error(result.message);
      toast.success(result.message);
      router.refresh();
    });
  return (
    <div className="flex flex-wrap gap-2">
      {status === "pending" || status === "rejected" ? (
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() =>
            run(() => reviewAction(formId, [registration], "approve"))
          }
        >
          Accept
        </Button>
      ) : null}
      {["pending", "confirmed", "waitlisted"].includes(status) ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            if (window.confirm("Reject this response?"))
              run(() => reviewAction(formId, [registration], "reject"));
          }}
        >
          Reject
        </Button>
      ) : null}
      {status === "waitlisted" ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            if (
              window.confirm(
                "Promote from the waitlist? Confirm you have reached this person first."
              )
            )
              run(() => promoteAction(formId, registration));
          }}
        >
          Promote from the waitlist
        </Button>
      ) : null}
      {completed || status === "confirmed" ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            run(() =>
              reviewAction(
                formId,
                [registration],
                completed ? "uncomplete" : "complete"
              )
            )
          }
        >
          {completed ? "Clear completed" : "Mark completed"}
        </Button>
      ) : null}
    </div>
  );
}
