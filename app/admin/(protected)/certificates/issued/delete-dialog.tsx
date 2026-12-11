"use client";

import { useState, useTransition } from "react";
import { Trash2, TriangleAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { certificateErrorMessage } from "@/lib/certificates/labels";
import { deleteCertificatesAction } from "../actions";

export type DeletionTarget = Parameters<typeof deleteCertificatesAction>[0];

export type DeletionOutcome = {
  deleted: number;
  numbers: string[];
  skipped: { id: string; number?: string; reason: string }[];
};

/** What the confirmation shows about the outcome: deleted, and why the others were not. */
export function outcomeText({ deleted, skipped }: DeletionOutcome) {
  const done = `${deleted} certificate${deleted === 1 ? "" : "s"} deleted permanently.`;
  const forbidden = skipped.filter((s) => s.reason === "FORBIDDEN").length;
  const missing = skipped.length - forbidden;
  return [
    done,
    forbidden
      ? `${forbidden} kept: you may not delete certificates of their committee or the Society.`
      : "",
    missing
      ? `${missing} not found: already deleted, or outside your access.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Confirms a permanent deletion (ADR 0048). One certificate is confirmed by typing its number,
 * several by typing how many. The server checks every certificate again.
 */
export function DeleteCertificatesDialog({
  open,
  onOpenChange,
  target,
  count,
  number,
  onDeleted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: DeletionTarget;
  count: number;
  /** The certificate's number when exactly one is deleted. */
  number?: string;
  onDeleted: (outcome: DeletionOutcome) => void;
}) {
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const expected = count === 1 && number ? number : String(count);
  const ready = typed.trim().toUpperCase() === expected.toUpperCase();
  const close = (next: boolean) => {
    if (pending) return;
    if (!next) {
      setTyped("");
      setProblem(null);
    }
    onOpenChange(next);
  };
  const submit = () =>
    start(async () => {
      setProblem(null);
      const result = await deleteCertificatesAction(target);
      if (result.code !== "SUCCESS") {
        setProblem(
          result.code === "COUNT_CHANGED"
            ? `${certificateErrorMessage(result.code)} They now number ${result.count}.`
            : result.code === "TOO_MANY"
              ? `${certificateErrorMessage(result.code)} (${result.count} match.)`
              : certificateErrorMessage(result.code)
        );
        return;
      }
      setTyped("");
      onDeleted(result as unknown as DeletionOutcome);
      onOpenChange(false);
    });
  return (
    <AlertDialog open={open} onOpenChange={close}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {count === 1
              ? "Delete this certificate permanently?"
              : `Delete ${count} certificates permanently?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            This cannot be undone. The{" "}
            {count === 1 ? "certificate is" : "certificates are"} removed from
            members&apos; profiles, download links stop working and public
            verification no longer finds {count === 1 ? "it" : "them"}. The
            audit history keeps a record of the deletion. Templates, media and
            member accounts are not touched. To withdraw a certificate but keep
            its record, revoke it instead.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="delete-certificates-confirm" className="block">
            {count === 1 && number
              ? "Type the certificate number to confirm:"
              : "Type the number of certificates to confirm:"}
            <span className="mt-1 block font-mono text-sm">{expected}</span>
          </Label>
          <Input
            id="delete-certificates-confirm"
            autoComplete="off"
            value={typed}
            disabled={pending}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
        {problem ? (
          <Alert variant="destructive" role="alert">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={!ready || pending}
            onClick={submit}
          >
            {pending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <Trash2 data-icon="inline-start" aria-hidden="true" />
            )}
            Delete permanently
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
