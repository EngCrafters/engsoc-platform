"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { adminErrorMessage } from "@/lib/admin-errors";
import type {
  AttendanceHistory,
  AttendanceList,
  AttendanceMode,
  AttendanceRow,
  CheckinSession,
} from "@/lib/event-management/server";
import {
  METHOD_LABELS,
  MODE_LABELS,
  STATE_LABELS,
  attendancePath,
  describeHistory,
  fromMuscatInput,
  toMuscatInput,
  type AttendanceScope,
} from "@/lib/event-management/attendance";
import {
  attendanceListAction,
  historyAction,
  manualAttendanceAction,
  sessionAction,
} from "./actions";
import { PassScanner } from "./pass-scanner";
type Session = CheckinSession & { url: string; qr: string };
const PAGE = 50;
const HISTORY_PAGE = 25;
const CHECKIN_REASONS = [
  ["qr_unavailable", "Couldn't scan the live code"],
  ["no_account", "Registered without a member account"],
  ["organizer_verified", "Verified in person by an organizer"],
] as const;
const UNDO_REASONS = [
  ["recorded_in_error", "Recorded by mistake"],
  ["not_present", "Not actually present"],
] as const;
const MODE_HELP: Record<AttendanceMode, string> = {
  registration_required:
    "Only members with a confirmed registration can check in.",
  open: "Any signed-in Society member can check in. Members without a seat are recorded as walk-ins.",
};
const STATE_TONE: Record<string, string> = {
  live: "border-emerald-600 text-emerald-700 dark:text-emerald-400",
  scheduled: "border-sky-600 text-sky-700 dark:text-sky-400",
  paused: "border-amber-600 text-amber-700 dark:text-amber-400",
  closed: "text-muted-foreground",
};
const WINDOW_ERROR =
  "Check the times: the session must close after it opens and within 12 hours of opening, and can be scheduled up to 30 days ahead (Oman time).";
const sessionError = (
  result: { code: string; field?: string },
  kind: AttendanceScope["kind"]
) =>
  result.code === "VALIDATION_ERROR" &&
  ["window", "opens", "closes"].includes(result.field ?? "")
    ? WINDOW_ERROR
    : result.code === "INVALID_TRANSITION"
      ? kind === "form"
        ? "Check-in needs a published or closed form with attendance turned on in its settings."
        : "Check-in needs a published event that is not archived."
      : adminErrorMessage(result.code);

export function AttendanceManager({
  scope: given,
  title,
  canManage,
  initialSession,
  printQr,
  initialList,
  initialHistory,
}: {
  /** The event or the registration form whose attendance this is (ADR 0047). */
  scope: AttendanceScope;
  title: string;
  canManage: boolean;
  initialSession: Session;
  printQr: string;
  /** Null when the account may run check-in but not see the list (no attendance.view). */
  initialList: AttendanceList | null;
  initialHistory: AttendanceHistory | null;
}) {
  const [session, setSession] = useState(initialSession);
  const [list, setList] = useState(initialList);
  const [history, setHistory] = useState(initialHistory);
  const [historyOffset, setHistoryOffset] = useState(0);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [opens, setOpens] = useState(
    initialSession.state === "scheduled" && initialSession.opensAt
      ? toMuscatInput(initialSession.opensAt)
      : ""
  );
  const [closes, setCloses] = useState(
    initialSession.state !== "closed" && initialSession.closesAt
      ? toMuscatInput(initialSession.closesAt)
      : ""
  );
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [offset, setOffset] = useState(0);
  // The choice shows at once; the saved session replaces it (or a refusal reverts it).
  const [modeChoice, setModeChoice] = useState<AttendanceMode | null>(null);
  const [manual, setManual] = useState<{
    row: AttendanceRow;
    attended: boolean;
    reason: string;
  } | null>(null);
  const display = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const refreshVersion = useRef(0);
  const canView = initialList !== null;
  // Stable across renders, so the loaders below keep their identity.
  const { kind, id } = given;
  const scope = useMemo<AttendanceScope>(() => ({ kind, id }), [kind, id]);
  const noun = kind === "form" ? "form" : "event";
  // ADR 0047: scanning, manual records and export are permissions of their own.
  const canScan = session.canScan ?? canManage;
  const canRecord = session.canRecord ?? canManage;
  const canExport = session.canExport ?? canView;

  const loadHistory = useCallback(async () => {
    if (!canView) return;
    const data = await historyAction(scope, historyOffset);
    if ("rows" in data && data.code === "SUCCESS") setHistory(data);
  }, [canView, scope, historyOffset]);
  const refresh = useCallback(async () => {
    if (busy.current) return;
    const version = ++refreshVersion.current;
    if (!canView) {
      const data = await sessionAction(scope, "read");
      if (version === refreshVersion.current && "qr" in data)
        setSession(data as Session);
      return;
    }
    const [data] = await Promise.all([
      attendanceListAction(scope, filter, search, offset),
      historyOffset === 0 ? loadHistory() : Promise.resolve(),
    ]);
    if (version !== refreshVersion.current) return;
    if ("rows" in data && data.code === "SUCCESS") {
      setList(data);
      if (data.session) setSession(data.session);
    } else setError(adminErrorMessage(data.code));
  }, [canView, scope, filter, search, offset, historyOffset, loadHistory]);
  const operate = useCallback(
    async (
      operation: string,
      input: { opens?: string; closes?: string; mode?: string } = {}
    ) => {
      if (busy.current) return;
      ++refreshVersion.current;
      busy.current = true;
      setPending(true);
      setError("");
      try {
        const data = await sessionAction(scope, operation, input);
        if ("qr" in data && data.qr) {
          const next = data as Session;
          setSession(next);
          if (operation === "open" || operation === "close") {
            setOpens(
              next.state === "scheduled" && next.opensAt
                ? toMuscatInput(next.opensAt)
                : ""
            );
            setCloses(
              next.state !== "closed" && next.closesAt
                ? toMuscatInput(next.closesAt)
                : ""
            );
          }
        } else setError(sessionError(data, scope.kind));
      } finally {
        busy.current = false;
        setPending(false);
      }
      if (operation !== "read") void loadHistory();
    },
    [scope, loadHistory]
  );
  const recordManual = async () => {
    if (!manual || busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const result = await manualAttendanceAction(
        scope,
        manual.row.id,
        manual.attended,
        manual.reason
      );
      if (result.code === "SUCCESS") setManual(null);
      else setError(adminErrorMessage(result.code));
    } finally {
      busy.current = false;
      setPending(false);
    }
    void refresh();
  };
  // Every few seconds while check-in is live, so the figures follow the door in real time.
  const live = session.state === "live";
  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const id = setInterval(() => void refresh(), live ? 5_000 : 15_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [refresh, live]);
  useEffect(() => {
    if (historyOffset === 0) return;
    const id = setTimeout(() => void loadHistory(), 0);
    return () => clearTimeout(id);
  }, [historyOffset, loadHistory]);
  // Every screen derives the same code from the minute; fetch the next one as the minute turns,
  // and the first one when a scheduled session opens. Nothing here changes the code for others.
  useEffect(() => {
    if (!session.refreshAt || !["live", "scheduled"].includes(session.state))
      return;
    const wait = Math.max(
      1_000,
      new Date(session.refreshAt).getTime() - Date.now() + 500
    );
    const id = setTimeout(() => void operate("read"), wait);
    return () => clearTimeout(id);
  }, [session.state, session.refreshAt, operate]);
  const format = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat("en-GB", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "Asia/Muscat",
        }).format(new Date(value))
      : "—";
  const rows = list ? list.rows.slice(0, PAGE) : [];
  const showsCode = live && Boolean(session.checkinCode);
  // An opening time schedules the session (a time already past opens it now).
  const scheduling = Boolean(opens && fromMuscatInput(opens));
  const statusText =
    session.state === "live"
      ? `Check-in open until ${format(session.closesAt)} (Oman time)`
      : session.state === "scheduled"
        ? `Check-in scheduled from ${format(session.opensAt)} to ${format(session.closesAt)} (Oman time)`
        : session.state === "paused"
          ? `Check-in paused · closes ${format(session.closesAt)} (Oman time)`
          : "Check-in closed";
  const rate =
    list && list.confirmed
      ? Math.round((list.registeredAttended / list.confirmed) * 100)
      : 0;
  return (
    <>
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive p-4 text-destructive"
        >
          {error}
        </p>
      )}
      <div className="grid gap-6 xl:grid-cols-[24rem_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <div className="grid content-start gap-4 rounded-lg border p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">Check-in session</h2>
              <span
                className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATE_TONE[session.state]}`}
              >
                {STATE_LABELS[session.state]}
              </span>
            </div>
            <p role="status" className="text-sm">
              {statusText}
            </p>
            <fieldset className="grid gap-2" disabled={!canManage || pending}>
              <legend className="mb-2 text-sm font-medium">
                Who can check in
              </legend>
              {(["registration_required", "open"] as const).map((mode) => (
                <label
                  key={mode}
                  className="flex cursor-pointer gap-3 rounded-md border p-3 text-sm has-[:checked]:border-primary has-[:disabled]:cursor-default"
                >
                  <input
                    type="radio"
                    name="attendance-mode"
                    value={mode}
                    className="mt-1"
                    checked={(modeChoice ?? session.mode) === mode}
                    onChange={() => {
                      setModeChoice(mode);
                      void operate("set_mode", { mode }).finally(() =>
                        setModeChoice(null)
                      );
                    }}
                  />
                  <span>
                    <span className="font-medium">{MODE_LABELS[mode]}</span>
                    <span className="block text-xs text-muted-foreground">
                      {MODE_HELP[mode]}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {canManage && (
              <>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
                  <div className="grid gap-1">
                    <Label htmlFor="checkin-opens">Opens (Oman time)</Label>
                    <Input
                      id="checkin-opens"
                      type="datetime-local"
                      value={opens}
                      onChange={(e) => setOpens(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      Leave empty to open now; schedule up to 30 days ahead.
                    </p>
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="checkin-closes">Closes (Oman time)</Label>
                    <Input
                      id="checkin-closes"
                      type="datetime-local"
                      value={closes}
                      onChange={(e) => setCloses(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      Leave empty for one hour after opening; at most 12 hours.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {session.state === "closed" ? (
                    <Button
                      disabled={pending}
                      onClick={() => void operate("open", { opens, closes })}
                    >
                      {scheduling ? "Schedule check-in" : "Open check-in"}
                    </Button>
                  ) : (
                    <>
                      {session.state === "paused" ? (
                        <Button
                          disabled={pending}
                          onClick={() => void operate("resume")}
                        >
                          Resume check-in
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          disabled={pending}
                          onClick={() => void operate("pause")}
                        >
                          Pause check-in
                        </Button>
                      )}
                      <Button
                        disabled={pending}
                        onClick={() => void operate("close")}
                      >
                        Close check-in
                      </Button>
                      <Button
                        variant="outline"
                        disabled={pending}
                        onClick={() => void operate("open", { opens, closes })}
                      >
                        Update times
                      </Button>
                      {session.state !== "scheduled" && (
                        <Button
                          variant="outline"
                          disabled={pending}
                          onClick={() => void operate("rotate")}
                        >
                          Issue new code
                        </Button>
                      )}
                    </>
                  )}
                </div>
                {session.state !== "closed" && (
                  <p className="text-xs text-muted-foreground">
                    Pausing stops all check-ins until you resume; resuming shows
                    a new code. Issue a new code only if a code was shared
                    outside the room: codes already scanned stop working and
                    every screen switches within seconds.
                  </p>
                )}
              </>
            )}
          </div>
          <div className="grid content-start gap-4 rounded-lg border p-5">
            <h2 className="font-semibold">Attendance QR</h2>
            <div
              ref={display}
              role={fullscreen ? "dialog" : undefined}
              aria-modal={fullscreen ? true : undefined}
              aria-label={fullscreen ? `${title} attendance QR` : undefined}
              onKeyDown={(event) => {
                if (event.key === "Escape") setFullscreen(false);
              }}
              className={
                fullscreen
                  ? "fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-white p-6 text-black"
                  : "grid gap-3"
              }
            >
              {fullscreen && (
                <h2 className="text-center text-2xl font-semibold">{title}</h2>
              )}
              {/* QR is generated server-side from this event's or form's public attendance URL. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={session.qr}
                alt={`Attendance QR for ${title}`}
                className={fullscreen ? "w-full max-w-lg" : "w-full"}
              />
              {fullscreen && (
                <Button onClick={() => setFullscreen(false)}>
                  Close display
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {showsCode
                ? `The live code changes every minute and each code works for ${session.codeMinutes} minutes. Every organizer screen shows the same code, so opening another screen changes nothing.`
                : session.state === "paused"
                  ? "Check-in is paused: this QR opens the attendance page only. Resume to show the live code."
                  : "This QR opens the attendance page. Open check-in to display the live code members scan to confirm."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setFullscreen(true)}>
                Display
              </Button>
              <Button variant="outline" asChild>
                <a href={printQr} download={`attendance-page-${scope.id}.png`}>
                  Download
                </a>
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  const print = window.open(
                    "",
                    "_blank",
                    "width=800,height=900"
                  );
                  if (!print) return;
                  print.opener = null;
                  const heading = print.document.createElement("h1");
                  heading.textContent = title;
                  const img = print.document.createElement("img");
                  img.src = printQr;
                  img.style.width = "min(90vw,600px)";
                  const note = print.document.createElement("p");
                  note.textContent = `Scan to open the attendance page and sign in. Attendance is confirmed by scanning the live code shown at the ${noun === "form" ? "activity" : "event"}.`;
                  print.document.body.append(heading, img, note);
                  img.onload = () => {
                    print.focus();
                    print.print();
                  };
                }}
              >
                Print
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Downloaded and printed codes open the attendance page so members
              can sign in early; they cannot record attendance on their own.
            </p>
          </div>
          {canScan && (
            <PassScanner
              scope={scope}
              live={live}
              onScanned={() => void refresh()}
            />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {!list && (
            <p className="rounded-lg border p-4 text-sm text-muted-foreground">
              Your access runs check-in for this {noun} but does not include
              seeing registrations and attendance.
            </p>
          )}
          {list && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-5">
                {[
                  ["Registered", list.confirmed],
                  ["Attended", list.attended],
                  ["Absent", list.absent],
                  ["Walk-ins", list.walkIns],
                  ["Waitlisted", list.waitlisted],
                ].map(([name, count]) => (
                  <div key={name} className="rounded-lg border p-4">
                    <p className="text-sm text-muted-foreground">{name}</p>
                    <p className="text-2xl font-semibold tabular-nums">
                      {count}
                    </p>
                  </div>
                ))}
              </div>
              <p className="text-sm text-muted-foreground">
                {rate}% of registered members attended ·{" "}
                {noun === "form" ? "Live QR" : "Event QR"} {list.methods.qr} ·
                Member pass {list.methods.pass} · Manual {list.methods.manual}
                {list.lastCheckInAt
                  ? ` · last check-in ${format(list.lastCheckInAt)}`
                  : ""}
              </p>
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  setOffset(0);
                  void refresh();
                }}
              >
                <div className="grid flex-1 gap-1">
                  <Label htmlFor="attendance-search">Search participants</Label>
                  <Input
                    id="attendance-search"
                    value={search}
                    maxLength={200}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setOffset(0);
                    }}
                    placeholder="Name or email"
                  />
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="attendance-filter">Status</Label>
                  <select
                    id="attendance-filter"
                    className="h-9 rounded-md border bg-background px-3 text-sm"
                    value={filter}
                    onChange={(e) => {
                      setFilter(e.target.value);
                      setOffset(0);
                    }}
                  >
                    <option value="all">All participants</option>
                    <option value="registered">Registered</option>
                    <option value="attended">Attended</option>
                    <option value="absent">Absent (not checked in)</option>
                    <option value="walk_in">Walk-ins</option>
                    <option value="waitlisted">Waitlisted</option>
                  </select>
                </div>
                <Button type="submit" variant="outline">
                  Refresh
                </Button>
              </form>
              {canExport && (
                <form
                  method="post"
                  action={`${attendancePath(scope)}/export`}
                  className="flex flex-wrap gap-2"
                >
                  <input type="hidden" name="filter" value={filter} />
                  <input type="hidden" name="search" value={search} />
                  <Button
                    type="submit"
                    variant="outline"
                    name="format"
                    value="csv"
                  >
                    Export attendance CSV
                  </Button>
                  <Button
                    type="submit"
                    variant="outline"
                    name="format"
                    value="xlsx"
                  >
                    Export attendance Excel
                  </Button>
                </form>
              )}
              <p aria-live="polite" className="text-sm text-muted-foreground">
                {list.total} matching participants · alphabetical · updates
                every {live ? "5" : "15"} seconds · timestamps in Oman time
              </p>
              {manual && (
                <div
                  role="group"
                  aria-label="Manual attendance"
                  className="grid gap-3 rounded-lg border p-4"
                >
                  <p className="text-sm font-medium" dir="auto">
                    {manual.attended
                      ? `Check in ${manual.row.name}`
                      : `Undo the check-in for ${manual.row.name}`}
                  </p>
                  <div className="grid gap-1">
                    <Label htmlFor="manual-reason">Reason</Label>
                    <select
                      id="manual-reason"
                      className="h-9 rounded-md border bg-background px-3 text-sm"
                      value={manual.reason}
                      onChange={(e) =>
                        setManual({ ...manual, reason: e.target.value })
                      }
                    >
                      {(manual.attended ? CHECKIN_REASONS : UNDO_REASONS).map(
                        ([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        )
                      )}
                    </select>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Recorded in the {noun}&apos;s audit with your account and
                    this reason.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      disabled={pending}
                      onClick={() => void recordManual()}
                    >
                      {manual.attended ? "Confirm check-in" : "Confirm undo"}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={pending}
                      onClick={() => setManual(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-left text-sm">
                  <thead className="border-b bg-muted/40">
                    <tr>
                      {[
                        "Name",
                        "Email",
                        "Admission",
                        "Registration",
                        "Attendance",
                        "Checked in",
                        ...(canRecord ? ["Action"] : []),
                      ].map((x) => (
                        <th key={x} className="p-3 font-medium">
                          {x}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id} className="border-b last:border-0">
                        <td className="p-3" dir="auto">
                          {row.name}
                          {!row.hasAccount && (
                            <span className="block text-xs text-muted-foreground">
                              Guest registration
                            </span>
                          )}
                        </td>
                        <td className="p-3">{row.email}</td>
                        <td className="p-3">
                          {row.walkIn ? "Walk-in" : "Registered"}
                        </td>
                        <td className="p-3">{row.status}</td>
                        <td className="p-3">
                          {row.attended
                            ? row.method === "manual"
                              ? "Attended · manual"
                              : row.method === "qr"
                                ? "Attended · QR"
                                : row.method === "pass"
                                  ? "Attended · pass"
                                  : "Attended"
                            : "Not checked in"}
                        </td>
                        <td className="whitespace-nowrap p-3">
                          {format(row.checkedInAt)}
                        </td>
                        {canRecord && (
                          <td className="p-3">
                            {row.status === "confirmed" && (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={pending}
                                onClick={() =>
                                  setManual({
                                    row,
                                    attended: !row.attended,
                                    reason: row.attended
                                      ? UNDO_REASONS[0][0]
                                      : CHECKIN_REASONS[0][0],
                                  })
                                }
                              >
                                {row.attended ? "Undo" : "Check in"}
                              </Button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!rows.length && (
                  <p className="p-4 text-sm text-muted-foreground">
                    No participants match these filters.
                  </p>
                )}
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => setOffset((o) => Math.max(0, o - PAGE))}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  disabled={list.rows.length <= PAGE}
                  onClick={() => setOffset((o) => o + PAGE)}
                >
                  Next
                </Button>
              </div>
            </>
          )}
          {history && (
            <section
              aria-labelledby="attendance-history"
              className="grid gap-3 rounded-lg border p-5"
            >
              <h2 id="attendance-history" className="font-semibold">
                Attendance history
              </h2>
              <p className="text-xs text-muted-foreground">
                Every attendance change on this {noun}, newest first, with the
                account that made it ({history.total} in all).
              </p>
              {history.rows.length ? (
                <ol className="grid gap-2 text-sm">
                  {history.rows.slice(0, HISTORY_PAGE).map((entry) => (
                    <li
                      key={entry.id}
                      className="grid gap-0.5 border-b pb-2 last:border-0 last:pb-0"
                    >
                      <span dir="auto">
                        {describeHistory(entry.action, entry.details)}
                        {entry.participant ? ` · ${entry.participant}` : ""}
                      </span>
                      <span
                        className="text-xs text-muted-foreground"
                        dir="auto"
                      >
                        {format(entry.occurredAt)} ·{" "}
                        {entry.selfService
                          ? "by the member"
                          : (entry.actor ?? "system")}
                        {entry.details.method &&
                        entry.action !== "attendance.walk_in"
                          ? ` · ${METHOD_LABELS[String(entry.details.method)] ?? ""}`
                          : ""}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No attendance activity yet.
                </p>
              )}
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={historyOffset === 0}
                  onClick={() =>
                    setHistoryOffset((o) => Math.max(0, o - HISTORY_PAGE))
                  }
                >
                  Newer
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={history.rows.length <= HISTORY_PAGE}
                  onClick={() => setHistoryOffset((o) => o + HISTORY_PAGE)}
                >
                  Older
                </Button>
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
