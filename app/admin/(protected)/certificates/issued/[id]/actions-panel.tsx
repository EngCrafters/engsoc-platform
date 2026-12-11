"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  resendAction,
  reissueAction,
  retryAction,
  retryEmailsAction,
  revokeAction,
} from "../../actions";
import { certificateErrorMessage } from "@/lib/certificates/labels";
import { DeleteCertificatesDialog, outcomeText } from "../delete-dialog";
import { toast } from "sonner";

/** Download, revoke, reissue, retry, resend and delete for one certificate (ADRs 0033, 0048). */
export function CertificateActions({
  id,
  number,
  status,
  canRevoke,
  canDelete = false,
  canRetry,
  hasEmail,
  emailFailed = false,
  canRetryEmail = false,
  replaced,
  issued,
}: {
  emailFailed?: boolean;
  canRetryEmail?: boolean;
  id: string;
  number: string;
  status: string;
  canRevoke: boolean;
  /** certificates.delete in the certificate's scope (ADR 0048). */
  canDelete?: boolean;
  canRetry: boolean;
  hasEmail: boolean;
  replaced: boolean;
  issued: boolean;
}) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [latest, setLatest] = useState(true);
  const [pending, setPending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [message, setMessage] = useState<{
    error: boolean;
    text: string;
  } | null>(null);
  const act = async (
    work: () => Promise<{ code: string; id?: string }>,
    done: string,
    go?: (r: { id?: string }) => string | null
  ) => {
    setPending(true);
    setMessage(null);
    const result = await work();
    setPending(false);
    if (result.code !== "SUCCESS")
      return setMessage({
        error: true,
        text:
          result.code === "ALREADY_REPLACED"
            ? "This certificate has already been replaced."
            : result.code === "NO_EMAIL"
              ? "This certificate has no email address."
              : result.code === "TEMPLATE_UNAVAILABLE"
                ? "The template is no longer published; reissue with the original version instead."
                : certificateErrorMessage(result.code),
      });
    setMessage({ error: false, text: done });
    setReason("");
    const next = go?.(result);
    if (next) router.push(next);
    else router.refresh();
  };
  return (
    <section
      aria-labelledby="c-actions"
      className="grid gap-3 rounded-lg border p-5"
    >
      <h2 id="c-actions" className="font-semibold">
        Actions
      </h2>
      {(status === "issued" || (status === "revoked" && issued)) && (
        <Button variant="outline" asChild>
          <a href={`/admin/certificates/issued/${id}/pdf?download`}>
            Download PDF
          </a>
        </Button>
      )}
      {status === "failed" && canRetry && (
        <Button
          variant="outline"
          disabled={pending}
          onClick={() =>
            void act(
              () => retryAction(id),
              "Retried: the certificate is being produced again."
            )
          }
        >
          Retry
        </Button>
      )}
      {emailFailed && canRetryEmail && hasEmail && (
        <Button
          variant="outline"
          disabled={pending}
          onClick={() =>
            void act(
              () => retryEmailsAction([id]),
              "The failed email is queued again. The certificate itself is unchanged."
            )
          }
        >
          Retry failed email
        </Button>
      )}
      {status === "issued" && canRevoke && hasEmail && (
        <Button
          variant="outline"
          disabled={pending}
          onClick={() =>
            void act(() => resendAction(id), "The email is queued again.")
          }
        >
          Resend email
        </Button>
      )}
      {canRevoke && !replaced && status !== "processing" && (
        <div className="grid gap-2 border-t pt-3">
          <Label htmlFor="c-reason">Reason (required)</Label>
          <Input
            id="c-reason"
            value={reason}
            maxLength={300}
            placeholder="For example: the name was misspelt"
            onChange={(e) => setReason(e.target.value)}
          />
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={latest}
              onChange={(e) => setLatest(e.target.checked)}
            />{" "}
            Reissue with the template&apos;s current version
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={pending || !reason.trim()}
              onClick={() =>
                void act(
                  () => reissueAction(id, reason, latest),
                  "Reissued with a new number; this one is revoked.",
                  (r) => (r.id ? `/admin/certificates/issued/${r.id}` : null)
                )
              }
            >
              Reissue
            </Button>
            {status !== "revoked" && (
              <Button
                variant="outline"
                className="text-destructive"
                disabled={pending || !reason.trim()}
                onClick={() => {
                  if (
                    window.confirm(
                      "Revoke this certificate? Verification will show it as revoked."
                    )
                  )
                    void act(() => revokeAction(id, reason), "Revoked.");
                }}
              >
                Revoke
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Reissuing creates a new certificate with a new number and revokes
            this one; public verification points to the new one.
          </p>
        </div>
      )}
      {message && (
        <p
          role={message.error ? "alert" : "status"}
          className={`text-sm ${message.error ? "text-destructive" : ""}`}
        >
          {message.text}
        </p>
      )}
      {canDelete && (
        <div className="grid gap-2 border-t pt-3">
          <p className="text-xs text-muted-foreground">
            Deleting removes the certificate for good: from the member&apos;s
            profile, its download links and public verification. Revoking keeps
            it on record as revoked.
          </p>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            onClick={() => setDeleting(true)}
          >
            Delete permanently
          </Button>
          <DeleteCertificatesDialog
            open={deleting}
            onOpenChange={setDeleting}
            target={{ ids: [id] }}
            count={1}
            number={number}
            onDeleted={(outcome) => {
              if (outcome.deleted) toast.success(outcomeText(outcome));
              else toast.warning(outcomeText(outcome));
              router.push("/admin/certificates/issued");
              router.refresh();
            }}
          />
        </div>
      )}
    </section>
  );
}
