"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { formStatusAction } from "@/app/admin/(protected)/forms/actions";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { RegistrationStatusText } from "@/lib/admin-events/registration";

/**
 * Where registration stands now, as visitors find it, with the manual close or reopen when the
 * viewer may use it (forms.publish). Shown by the event editor and the form's settings.
 */
export function RegistrationState({
  status,
  change,
}: {
  status: RegistrationStatusText;
  change: { formId: string; action: "close" | "reopen" } | null;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border px-3.5 py-3">
      <div className="min-w-0">
        <p className="text-sm">
          <span className="text-muted-foreground">On the website now: </span>
          <span className="font-medium">{status.title}</span>
        </p>
        {status.detail ? (
          <p className="mt-0.5 text-xs text-muted-foreground">
            {status.detail}
          </p>
        ) : null}
      </div>
      {change ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="text-xs text-muted-foreground">
            Takes effect at once, without saving
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() =>
              start(async () => {
                const result = await formStatusAction(
                  change.formId,
                  change.action
                );
                if (!result.ok) return void toast.error(result.message);
                toast.success(result.message);
                router.refresh();
              })
            }
          >
            {busy ? <Spinner data-icon="inline-start" /> : null}
            {change.action === "close"
              ? "Close registration"
              : "Reopen registration"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
