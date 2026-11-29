"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { UserPlus } from "lucide-react";
import { toast } from "sonner";
import { EmptyState } from "@/components/admin/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { JoinRequest } from "@/lib/administration/enrollment";
import { formatWhen } from "@/lib/administration/labels";
import { decideJoinRequestAction } from "./enrollment-actions";

const STATUS: Record<JoinRequest["status"], string> = {
  pending: "Waiting",
  approved: "Approved",
  declined: "Declined",
  cancelled: "Cancelled",
};
const MEMBERSHIP: Record<JoinRequest["applicationStatus"], string> = {
  pending_review: "Membership under review",
  approved: "Society member",
  rejected: "Membership not approved",
};

/**
 * The committee choices made at registration (ADR 0036). A request is separate from the Society
 * membership: it can be approved once the applicant is a member, which puts them on the roster
 * (with the team they chose). Nothing here gives a position or dashboard access.
 */
export function JoinRequests({
  committeeId,
  archived,
  requests,
  canDecide,
}: {
  committeeId: string;
  archived: boolean;
  requests: JoinRequest[];
  canDecide: boolean;
}) {
  if (requests.length === 0)
    return (
      <EmptyState
        icon={UserPlus}
        title="No join requests yet"
        description="Registrants who choose this committee or one of its teams appear here."
      />
    );
  return (
    <ul className="flex flex-col divide-y rounded-md border">
      {requests.map((request) => (
        <RequestRow
          key={request.requestId}
          committeeId={committeeId}
          request={request}
          canDecide={canDecide && !archived}
        />
      ))}
    </ul>
  );
}

function RequestRow({
  committeeId,
  request,
  canDecide,
}: {
  committeeId: string;
  request: JoinRequest;
  canDecide: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const waiting = request.status === "pending";
  const member = Boolean(request.memberId);

  const decide = (decision: "approve" | "decline") =>
    start(async () => {
      const result = await decideJoinRequestAction(
        committeeId,
        request.requestId,
        request.revision,
        decision,
        decision === "decline" ? note : ""
      );
      if (result.code === "SUCCESS") {
        toast.success(result.message);
        setDeclining(false);
        setNote("");
      } else toast.error(result.message);
      router.refresh();
    });

  return (
    <li className="flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium">{request.name}</span>
          <span className="text-xs break-all text-muted-foreground">
            {request.email}
          </span>
          <span className="text-xs text-muted-foreground">
            {request.team ? `Team: ${request.team.en}` : "The committee itself"}{" "}
            · asked {formatWhen(request.createdAt)}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge
            variant={
              request.status === "approved"
                ? "secondary"
                : request.status === "pending"
                  ? "default"
                  : "outline"
            }
          >
            {STATUS[request.status]}
          </Badge>
          <Badge variant="outline">
            {MEMBERSHIP[request.applicationStatus]}
          </Badge>
          {request.onRoster && request.status !== "approved" ? (
            <Badge variant="outline">Already on the roster</Badge>
          ) : null}
        </div>
      </div>
      {request.status !== "pending" && request.decidedAt ? (
        <p className="text-xs text-muted-foreground">
          {STATUS[request.status]} {formatWhen(request.decidedAt)}
          {request.decidedByEmail ? ` by ${request.decidedByEmail}` : ""}
          {request.note ? ` · “${request.note}”` : ""}
        </p>
      ) : null}
      {waiting && canDecide ? (
        declining ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor={`decline-${request.requestId}`}>
              Note for the record (optional)
            </Label>
            <Textarea
              id={`decline-${request.requestId}`}
              value={note}
              maxLength={500}
              rows={2}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => decide("decline")}
              >
                Decline request
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => setDeclining(false)}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busy || !member}
              onClick={() => decide("approve")}
            >
              Approve and add to roster
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setDeclining(true)}
            >
              Decline
            </Button>
            {!member ? (
              <span className="text-xs text-muted-foreground">
                {request.applicationStatus === "rejected"
                  ? "Their membership was not approved."
                  : "Can be approved once they are a Society member."}
              </span>
            ) : null}
          </div>
        )
      ) : null}
    </li>
  );
}
