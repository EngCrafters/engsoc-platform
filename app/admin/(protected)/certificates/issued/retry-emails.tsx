"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { retryEmailsAction } from "../actions";

/**
 * Sends the failed emails of the certificates shown again (ADR 0041). The certificates are not
 * issued again; each email gets a new attempt with a fresh link.
 */
export function RetryFailedEmails({ ids }: { ids: string[] }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 p-3 text-sm">
      <span>
        {ids.length} email{ids.length === 1 ? "" : "s"} on this page failed.
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const result = await retryEmailsAction(ids);
            setMessage(
              result.code === "SUCCESS"
                ? `${result.retried} email${result.retried === 1 ? "" : "s"} queued again.`
                : result.code === "NOTHING_TO_RETRY"
                  ? "Nothing to retry: you may not have the permission for these certificates."
                  : "The emails could not be queued. Try again."
            );
            router.refresh();
          })
        }
      >
        Retry failed emails
      </Button>
      {message ? (
        <span role="status" className="text-muted-foreground">
          {message}
        </span>
      ) : null}
    </div>
  );
}
