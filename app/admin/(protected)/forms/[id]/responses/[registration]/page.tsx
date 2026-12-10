import Link from "next/link";
import { ErrorState } from "@/components/admin/error-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireAnyPermission, isUuid } from "@/lib/administration/access";
import { logServerError } from "@/lib/api/log";
import { formGet, formResponse } from "@/lib/forms/server";
import { answerText, isQuestion, localized } from "@/lib/forms/structure";
import { STATUS_LABELS } from "@/lib/forms/types";
import { ReviewButtons } from "./review-buttons";

export const dynamic = "force-dynamic";

const when = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Muscat",
      }).format(new Date(iso))
    : "—";

/**
 * One response (ADR 0046), read with the questions of the version the person answered, so it
 * stays readable after the form changes.
 */
export default async function ResponsePage({
  params,
}: {
  params: Promise<{ id: string; registration: string }>;
}) {
  const actor = await requireAnyPermission("forms.responses");
  const { id, registration } = await params;
  if (!actor || !isUuid(id) || !isUuid(registration))
    return (
      <ErrorState
        title="This response is unavailable"
        description="It does not exist or is outside your access."
      />
    );
  let data: Awaited<ReturnType<typeof formResponse>> | null = null;
  let form: Awaited<ReturnType<typeof formGet>>["form"];
  try {
    [data, { form }] = await Promise.all([
      formResponse(actor.userId, registration),
      formGet(actor.userId, id),
    ]);
  } catch (error) {
    logServerError("form_response_failed", error);
  }
  const r = data?.response;
  if (!data || data.code !== "SUCCESS" || !r || data.formId !== id || !form)
    return (
      <ErrorState
        title="This response is unavailable"
        description="It does not exist or is outside your access."
      />
    );
  const structure = data.structure ?? { items: [] };
  const files = Object.fromEntries(r.uploads.map((u) => [u.id, u]));
  const changed =
    form.publishedVersion !== null && r.formVersion !== form.publishedVersion;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href={`/admin/forms/${id}/responses`}>Back to responses</Link>
        </Button>
        {form.abilities.review ? (
          <ReviewButtons
            formId={id}
            registration={r.id}
            status={r.status}
            completed={Boolean(r.completedAt)}
          />
        ) : null}
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {r.name}
            <Badge>{STATUS_LABELS[r.status]}</Badge>
            {r.member ? (
              <Badge variant="secondary">Society member</Badge>
            ) : (
              <Badge variant="outline">Guest</Badge>
            )}
            {r.walkIn ? <Badge variant="outline">Walk-in</Badge> : null}
            {r.completedAt ? (
              <Badge variant="secondary">Completed</Badge>
            ) : null}
          </CardTitle>
          <CardDescription>
            {r.email}
            {r.phone ? ` · ${r.phone}` : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-1 text-sm md:grid-cols-2">
          <p>Submitted: {when(r.registeredAt)}</p>
          <p>
            Reviewed: {when(r.reviewedAt)}
            {data.reviewer ? ` by ${data.reviewer}` : ""}
          </p>
          <p>
            Answered version {r.formVersion}
            {changed
              ? ` (the form is now at version ${form.publishedVersion})`
              : ""}
          </p>
          {r.completedAt ? <p>Completed: {when(r.completedAt)}</p> : null}
          {form.attendanceEnabled ? (
            <p>
              Attendance:{" "}
              {r.attended
                ? `checked in ${when(r.checkedInAt)}`
                : "not checked in"}
            </p>
          ) : null}
        </CardContent>
      </Card>
      {r.team ? (
        <Card>
          <CardHeader>
            <CardTitle>Team “{r.team.name}”</CardTitle>
            <CardDescription>
              {r.team.members.length + 1} people; {r.name} leads.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-1 text-sm">
              {r.team.members.map((m) => (
                <li key={m.email} className="flex flex-wrap items-center gap-2">
                  <span>{m.name}</span>
                  <span className="text-muted-foreground">{m.email}</span>
                  {m.member ? (
                    <Badge variant="secondary">
                      Member{m.memberName ? `: ${m.memberName}` : ""}
                    </Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Answers</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="flex flex-col gap-3">
            {structure.items
              .filter((i) => isQuestion(i.type))
              .map((item) => {
                const value = r.answers[item.id];
                const file =
                  item.type === "file" && typeof value === "string"
                    ? files[value]
                    : undefined;
                return (
                  <div key={item.id} className="flex flex-col gap-0.5">
                    <dt className="text-sm font-medium">
                      {localized(item.label, "en") || "Untitled question"}
                      {localized(item.label, "ar") &&
                      localized(item.label, "ar") !==
                        localized(item.label, "en") ? (
                        <span
                          className="ms-2 text-muted-foreground"
                          dir="rtl"
                          lang="ar"
                        >
                          {localized(item.label, "ar")}
                        </span>
                      ) : null}
                    </dt>
                    <dd className="text-sm whitespace-pre-line">
                      {value === undefined ? (
                        <span className="text-muted-foreground">
                          Not answered (or not shown)
                        </span>
                      ) : file ? (
                        <a
                          className="underline"
                          href={`/admin/forms/files/${file.id}`}
                        >
                          {file.fileName} ({Math.ceil(file.byteSize / 1024)} KB)
                        </a>
                      ) : (
                        answerText(item, value, "en")
                      )}
                    </dd>
                  </div>
                );
              })}
            {!structure.items.some((i) => isQuestion(i.type)) ? (
              <p className="text-sm text-muted-foreground">
                This version asked only for name, email and phone.
              </p>
            ) : null}
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
