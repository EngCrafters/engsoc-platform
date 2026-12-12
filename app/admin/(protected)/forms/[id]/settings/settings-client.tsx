"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { Eye, SlidersHorizontal } from "lucide-react";
import { ConflictAlert } from "@/components/admin/conflict-alert";
import { EditorSection } from "@/components/admin/editor-section";
import {
  SaveBar,
  useSaveShortcut,
  useUnsavedWarning,
} from "@/components/admin/save-bar";
import { teammateMessage } from "@/components/forms/copy-teammates";
import { FormPreview } from "@/components/forms/form-preview";
import { RegistrationState } from "@/components/forms/registration-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  FormDescription,
  FormField,
  FormMessage,
} from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { EVENT_DATE_RANGE } from "@/lib/admin-events/validation";
import { mergeEdits } from "@/lib/edits";
import {
  changedSettings,
  formHeading,
  formRegistrationStatus,
  manualChange,
  repeatsEvent,
  settingsOf,
  settingsProblems,
  settingsSpec,
  SETTINGS_LIMITS,
  type SettingsDraft,
  type SettingsErrors,
  type SettingsField,
} from "@/lib/forms/settings";
import { isQuestion, localized, type Language } from "@/lib/forms/structure";
import { FORM_STATUS_LABELS, type AdminForm } from "@/lib/forms/types";
import { cn } from "@/lib/utils";
import { saveFormAction } from "../../actions";
import { FormCopies, FormRemoval, type Owner } from "./form-copies";

const SELECT =
  "h-10 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50";
const LINK =
  "font-medium text-foreground underline underline-offset-2 hover:no-underline";

/** The event's own texts, so its form does not repeat them; null when the viewer can't see it. */
export type EventTexts = {
  titles: (string | null)[];
  descriptions: (string | null)[];
};

/** The order problems are shown and focused in. */
const ORDER: readonly SettingsField[] = [
  "titleEn",
  "titleAr",
  "descriptionEn",
  "descriptionAr",
  "projectId",
  "opensAt",
  "closesAt",
  "teamMin",
  "teamMax",
  "capacity",
  "activityStartsAt",
  "activityEndsAt",
  "activityLocation",
  "attendanceEnabled",
];
const idOf = (field: SettingsField) => `setting-${field}`;

/** A setting that is on or off, with what each means. */
function Toggle({
  id,
  label,
  hint,
  checked,
  disabled,
  error,
  onChange,
}: {
  id: string;
  label: string;
  hint: ReactNode;
  checked: boolean;
  disabled: boolean;
  error?: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="grid gap-1">
        <Label htmlFor={id}>{label}</Label>
        <FormDescription id={`${id}-description`}>{hint}</FormDescription>
        {error ? <FormMessage id={`${id}-error`}>{error}</FormMessage> : null}
      </div>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-describedby={`${id}-description`}
        className="mt-0.5"
      />
    </div>
  );
}

/** Something decided elsewhere, shown where an administrator would look for it. */
function SetElsewhere({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1">
      <p className="text-sm">
        <span className="font-medium">{label}: </span>
        {value}
      </p>
      <FormDescription>{children}</FormDescription>
    </div>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * A form's settings (ADRs 0046, 0047, 0053): what people see, when and how they register, and what
 * follows, each with where it takes effect, beside a preview of the form as it would be saved. An
 * event's form takes its places, phone question, date and place from the event.
 */
export function SettingsClient({
  form: initial,
  eventTexts,
  projects,
  templateOwners,
}: {
  form: AdminForm;
  eventTexts: EventTexts | null;
  projects: { id: string; title: string }[];
  templateOwners: Owner[];
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [saved, setSaved] = useState(() => ({
    from: initial,
    form: initial,
    draft: settingsOf(initial),
  }));
  const [draft, setDraft] = useState(saved.draft);
  const [errors, setErrors] = useState<SettingsErrors>({});
  const [conflict, setConflict] = useState(false);
  const [busy, start] = useTransition();
  const [view, setView] = useState<"settings" | "preview">("settings");
  const [language, setLanguage] = useState<Language>("en");
  const [stage, setStage] = useState<"form" | "after">("form");

  /** A newer version of the form: edits made since `before` stay. */
  function take(next: AdminForm, before: SettingsDraft, from = saved.from) {
    const after = settingsOf(next);
    setSaved({ from, form: next, draft: after });
    setDraft((now) => mergeEdits(now, before, after));
  }
  if (saved.from !== initial) take(initial, saved.draft, initial);

  const { form } = saved;
  const base = `/admin/forms/${form.id}`;
  const event = form.context.kind === "event" ? form.context : null;
  const eventHref = event && eventTexts && `/admin/events/${event.eventId}`;
  const archived = form.status === "archived";
  const locked = !form.abilities.edit || archived;
  const dirty = !locked && changedSettings(draft, saved.draft).length > 0;
  const allowLeaving = useUnsavedWarning(dirty);
  useSaveShortcut(formRef, { off: locked, busy });

  const set = (change: Partial<SettingsDraft>) => {
    setDraft((now) => ({ ...now, ...change }));
    setErrors((now) => {
      const left = { ...now };
      for (const field of Object.keys(change) as SettingsField[])
        delete left[field];
      // Two dates or sizes are checked together.
      if ("opensAt" in change || "closesAt" in change) delete left.closesAt;
      if ("teamMin" in change || "teamMax" in change) delete left.teamMax;
      if ("activityStartsAt" in change || "activityEndsAt" in change) {
        delete left.activityStartsAt;
        delete left.activityEndsAt;
      }
      return left;
    });
  };

  // The first problem takes the focus once the settings are in view.
  const focusNext = useRef(false);
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    const first = ORDER.find((field) => errors[field]);
    if (first) document.getElementById(idOf(first))?.focus();
  }, [errors]);
  function show(found: SettingsErrors) {
    focusNext.current = true;
    setView("settings");
    setErrors(found);
  }

  function save() {
    const found = settingsProblems(draft, form);
    if (Object.keys(found).length) return show(found);
    setErrors({});
    const spec = settingsSpec(draft, saved.draft, Boolean(event));
    if (!Object.keys(spec).length)
      return void toast("Everything is saved already.");
    const sent = draft;
    start(async () => {
      const result = await saveFormAction(form.id, form.revision, spec);
      if (result.ok) {
        setConflict(false);
        take(result.form, sent);
        toast.success("Settings saved.");
        router.refresh();
      } else if (result.code === "STALE_REVISION") setConflict(true);
      else if (result.field && ORDER.includes(result.field as SettingsField))
        show({ [result.field]: result.message });
      else toast.error(result.message);
    });
  }

  // ---------------------------------------------------------------------- fields

  const describe = (field: SettingsField, hint: boolean) =>
    errors[field]
      ? `${idOf(field)}-error`
      : hint
        ? `${idOf(field)}-description`
        : undefined;
  /** Text in one language; the preview follows the one being written. */
  const text = (
    field: SettingsField &
      (
        | `title${"En" | "Ar"}`
        | `description${"En" | "Ar"}`
        | `confirmation${"En" | "Ar"}`
      ),
    label: string,
    max: number,
    { hint, rows }: { hint?: string; rows?: string } = {}
  ) => {
    const ar = field.endsWith("Ar");
    const common = {
      id: idOf(field),
      lang: ar ? "ar" : "en",
      dir: ar ? "rtl" : "ltr",
      maxLength: max,
      disabled: locked,
      value: draft[field],
      onChange: (
        input: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
      ) => set({ [field]: input.target.value }),
      onFocus: () => {
        setLanguage(ar ? "ar" : "en");
        setStage(field.startsWith("confirmation") ? "after" : "form");
      },
      "aria-invalid": errors[field] ? true : undefined,
      "aria-describedby": describe(field, Boolean(hint)),
    } as const;
    return (
      <FormField
        key={field}
        htmlFor={common.id}
        label={label}
        error={errors[field]}
        description={hint}
      >
        {rows ? (
          <Textarea {...common} className={cn("leading-relaxed", rows)} />
        ) : (
          <Input {...common} className="h-10" />
        )}
      </FormField>
    );
  };
  const input = (
    field: SettingsField &
      (
        | `${"opens" | "closes" | "activityStarts" | "activityEnds"}At`
        | "capacity"
        | "teamMin"
        | "teamMax"
        | "activityLocation"
      ),
    label: string,
    props: React.ComponentProps<"input">,
    hint?: string
  ) => (
    <FormField
      key={field}
      htmlFor={idOf(field)}
      label={label}
      error={errors[field]}
      description={hint}
      className="content-start"
    >
      <Input
        {...props}
        id={idOf(field)}
        disabled={locked}
        value={draft[field]}
        onChange={(e) => set({ [field]: e.target.value })}
        className="h-10"
        aria-invalid={errors[field] ? true : undefined}
        aria-describedby={describe(field, Boolean(hint))}
      />
    </FormField>
  );
  const date = (
    field: `${"opens" | "closes" | "activityStarts" | "activityEnds"}At`,
    label: string,
    hint?: string
  ) =>
    input(
      field,
      label,
      {
        type: "datetime-local",
        min: EVENT_DATE_RANGE.min,
        max: EVENT_DATE_RANGE.max,
      },
      hint
    );
  const choose = <
    F extends SettingsField &
      (
        | "audience"
        | "participation"
        | "teamMembers"
        | "phoneMode"
        | "acceptance"
        | "projectId"
      ),
  >(
    field: F,
    label: string,
    options: readonly (readonly [SettingsDraft[F], string])[],
    hint?: string
  ) => (
    <FormField
      key={field}
      htmlFor={idOf(field)}
      label={label}
      error={errors[field]}
      description={hint}
      className="content-start"
    >
      <select
        id={idOf(field)}
        className={SELECT}
        disabled={locked}
        value={draft[field]}
        onChange={(e) =>
          set({ [field]: e.target.value } as Partial<SettingsDraft>)
        }
        aria-invalid={errors[field] ? true : undefined}
        aria-describedby={describe(field, Boolean(hint))}
      >
        {options.map(([value, words]) => (
          <option key={value} value={value}>
            {words}
          </option>
        ))}
      </select>
    </FormField>
  );

  // ---------------------------------------------------------------------- what the preview shows

  const published = form.published ?? form.draft;
  const unpublished =
    JSON.stringify(form.draft) !== JSON.stringify(form.published);
  const questions = published.items.filter((item) => isQuestion(item.type));
  const teams = draft.participation !== "individual";
  const size = (value: string) =>
    /^\d{1,2}$/.test(value.trim()) && Number(value) >= 2 ? Number(value) : null;
  const preview = {
    structure: published,
    participation: draft.participation,
    teamMin: teams ? size(draft.teamMin) : null,
    teamMax: teams ? size(draft.teamMax) : null,
    teamMembers: draft.teamMembers,
    name:
      localized(
        event ? event.title : { en: draft.titleEn, ar: draft.titleAr },
        language
      ) || localized(form.title, language),
  };
  const repeats = eventTexts
    ? repeatsEvent(draft, eventTexts)
    : { title: false, description: false };
  const closesLate =
    event && draft.closesAt && !errors.closesAt
      ? Date.parse(`${draft.closesAt}:00+04:00`) > Date.parse(event.date)
      : false;
  const status = formRegistrationStatus(form);
  const change = manualChange(form);
  const bilingual =
    "Visitors read the language the website is in. Where one language is empty they see the other.";

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <SaveBar
        form="form-settings"
        label={FORM_STATUS_LABELS[form.status]}
        status={
          archived
            ? "Read-only until the form is restored"
            : !form.abilities.edit
              ? "Read-only: changes need the Edit registration forms permission"
              : undefined
        }
        dirty={dirty}
        saving={busy}
        disabled={locked}
        note={`Revision ${form.revision}`}
        action="Save settings"
      />
      {conflict ? (
        <ConflictAlert
          what="form"
          onReload={() => {
            allowLeaving();
            window.location.reload();
          }}
        />
      ) : null}
      <SegmentedControl
        label="View"
        value={view}
        onChange={setView}
        className="@4xl/main:hidden"
        options={[
          {
            value: "settings",
            content: (
              <>
                <SlidersHorizontal
                  aria-hidden="true"
                  data-icon="inline-start"
                />
                Settings
              </>
            ),
          },
          {
            value: "preview",
            content: (
              <>
                <Eye aria-hidden="true" data-icon="inline-start" />
                Preview
              </>
            ),
          },
        ]}
      />
      <div className="grid items-start gap-x-10 gap-y-8 @4xl/main:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]">
        <form
          id="form-settings"
          ref={formRef}
          noValidate
          onSubmit={(submit) => {
            submit.preventDefault();
            save();
          }}
          className={cn(
            "@container min-w-0 flex-col divide-y *:py-8 *:first:pt-0 *:last:pb-0 @4xl/main:flex [&_:is(input,select,textarea,button)]:scroll-mt-28",
            view === "settings" ? "flex" : "hidden"
          )}
        >
          <EditorSection
            title="Title and introduction"
            description={
              event
                ? "The form's own words. The event's title and description are edited on the event, and its page already shows them above the form."
                : "What people read at the top of the form's page."
            }
          >
            {text("titleEn", "Form title in English", SETTINGS_LIMITS.title)}
            {text("titleAr", "Form title in Arabic", SETTINGS_LIMITS.title)}
            <FormDescription className="-mt-2 max-w-prose">
              {event
                ? "Where it appears: the heading of the registration section on the event's page, the form's own page, and the dashboard's lists. Leave both empty unless the section needs its own name, such as “Team entry”: it then says “Registration”."
                : "Where it appears: the heading of the form's page, the browser tab, links to the form, people's own list of registrations, and the activity's name in its emails and certificates."}
            </FormDescription>
            {repeats.title ? (
              <Alert>
                <AlertTitle>This repeats the event&apos;s title</AlertTitle>
                <AlertDescription>
                  The page already shows it at the top, so the registration
                  section keeps the heading “Registration”. You can leave the
                  form&apos;s title empty.
                </AlertDescription>
              </Alert>
            ) : null}
            {text(
              "descriptionEn",
              "Introduction in English",
              SETTINGS_LIMITS.description,
              { rows: "min-h-24" }
            )}
            {text(
              "descriptionAr",
              "Introduction in Arabic",
              SETTINGS_LIMITS.description,
              { rows: "min-h-24" }
            )}
            <FormDescription className="-mt-2 max-w-prose">
              Where it appears: between the heading and the first question. Say
              who should register, what to prepare, or how selection works.
              {event
                ? " It is never used in emails."
                : " Search results and shared links use it too; emails don't."}{" "}
              {bilingual}
            </FormDescription>
            {repeats.description ? (
              <Alert>
                <AlertTitle>
                  This repeats the event&apos;s description
                </AlertTitle>
                <AlertDescription>
                  Visitors would read it twice on the same page. Clear it, or
                  write only what concerns the registration.
                </AlertDescription>
              </Alert>
            ) : null}
            {!event
              ? choose(
                  "projectId",
                  "Linked project",
                  [
                    ["", "None: the form stands alone"],
                    ...(form.context.kind === "project" &&
                    !projects.some((p) => p.id === saved.draft.projectId)
                      ? [
                          [
                            form.context.projectId,
                            "The current project",
                          ] as const,
                        ]
                      : []),
                    ...projects.map((p) => [p.id, p.title] as const),
                  ],
                  "The project's page on the website links to this form."
                )
              : null}
          </EditorSection>

          <EditorSection
            title="When registration is open"
            description="Oman time (UTC+04:00)."
          >
            <RegistrationState
              status={status}
              change={change && { formId: form.id, action: change }}
            />
            {!form.abilities.publish ? (
              <FormDescription>
                Closing and reopening it by hand needs the Publish registration
                forms permission.
              </FormDescription>
            ) : null}
            <div className="grid gap-5 @lg:grid-cols-2">
              {date(
                "opensAt",
                "Registration opens (optional)",
                event
                  ? "Empty: as soon as the event is published. Until then visitors see this date."
                  : "Empty: as soon as the form is published. Until then visitors see this date."
              )}
              {date(
                "closesAt",
                "Registration closes (optional)",
                event
                  ? closesLate
                    ? "This is after the event starts, so registration closes when it starts."
                    : "Empty: when the event starts. Registration never stays open after that."
                  : "Empty: when you close it by hand."
              )}
            </div>
            {event ? (
              <FormDescription>
                These are the dates in the event&apos;s own Registration
                section: changing them here changes them there.
              </FormDescription>
            ) : null}
          </EditorSection>

          <EditorSection title="Who can register">
            {choose(
              "audience",
              "Who may register",
              [
                ["anyone", "Anyone: members and guests"],
                ["members", "Society members only"],
              ],
              draft.audience === "members"
                ? "Visitors are asked to sign in. Someone without an active membership can't register."
                : "Guests give their name and email. Members may sign in to register with their profile."
            )}
            {choose(
              "participation",
              "Individuals or teams",
              [
                ["individual", "Individuals only"],
                ["team", "Teams only"],
                ["either", "Individuals or teams"],
              ],
              draft.participation === "individual"
                ? "Each person registers alone."
                : draft.participation === "team"
                  ? "The team leader registers once for the whole team: one registration, with a name and an email for every teammate."
                  : "People choose first. A team leader registers once for the whole team."
            )}
            {teams ? (
              <>
                <div className="grid gap-5 @lg:grid-cols-2">
                  {(["teamMin", "teamMax"] as const).map((field) =>
                    input(
                      field,
                      field === "teamMin" ? "Smallest team" : "Largest team",
                      {
                        type: "number",
                        inputMode: "numeric",
                        min: SETTINGS_LIMITS.teamMin,
                        max: SETTINGS_LIMITS.teamMax,
                      },
                      field === "teamMin"
                        ? "People in a team, the leader included."
                        : "Teams outside these sizes are refused."
                    )
                  )}
                </div>
                {choose(
                  "teamMembers",
                  "Who may be a teammate",
                  [
                    ["anyone", "Anyone"],
                    ["members", "Society members only"],
                  ],
                  draft.teamMembers === "members"
                    ? "Each teammate's email must belong to an active membership."
                    : "Teammates need no account."
                )}
                <div className="grid gap-2 rounded-lg border p-3.5">
                  <p className="text-sm font-medium">
                    What the leader asks teammates for
                  </p>
                  <FormDescription>
                    Beside the team&apos;s fields, “Copy required details”
                    copies this message, made from the form&apos;s own
                    questions. Choose which questions are about teammates under{" "}
                    <Link href={`${base}/build`} className={LINK}>
                      Build form
                    </Link>
                    .
                  </FormDescription>
                  <div
                    lang={language}
                    dir={language === "ar" ? "rtl" : "ltr"}
                    className="max-h-64 overflow-y-auto rounded-md bg-muted/50 p-3 text-sm whitespace-pre-wrap"
                    tabIndex={0}
                    role="region"
                    aria-label="Message for teammates"
                  >
                    {teammateMessage({ ...preview, language })}
                  </div>
                </div>
              </>
            ) : null}
          </EditorSection>

          <EditorSection title="What the form asks">
            <SetElsewhere label="Always asked" value="full name and email">
              Signed-in members don&apos;t type them: they come from their
              profile.
            </SetElsewhere>
            {event ? (
              <SetElsewhere
                label="Phone number"
                value={
                  form.state.phoneMode === "required" ? "required" : "optional"
                }
              >
                Set in the event&apos;s Registration section
                {eventHref ? (
                  <>
                    :{" "}
                    <Link href={eventHref} className={LINK}>
                      open the event
                    </Link>
                  </>
                ) : null}
                .
              </SetElsewhere>
            ) : (
              choose("phoneMode", "Phone number", [
                ["hidden", "Not asked"],
                ["optional", "Optional"],
                ["required", "Required"],
              ])
            )}
            <SetElsewhere
              label="Your questions"
              value={
                questions.length
                  ? `${plural(questions.length, "question")}, ${questions.filter((q) => q.required).length} required`
                  : "none yet"
              }
            >
              Added, ordered and marked as required under{" "}
              <Link href={`${base}/build`} className={LINK}>
                Build form
              </Link>
              .
              {unpublished
                ? " The builder has changes that people don't see until they are published."
                : ""}
            </SetElsewhere>
          </EditorSection>

          <EditorSection title="Places and acceptance">
            {event ? (
              <SetElsewhere
                label="Capacity"
                value={
                  form.state.capacity
                    ? plural(form.state.capacity, "place")
                    : "no limit"
                }
              >
                Set in the event&apos;s Registration section
                {eventHref ? (
                  <>
                    :{" "}
                    <Link href={eventHref} className={LINK}>
                      open the event
                    </Link>
                  </>
                ) : null}
                . A team takes one place.
              </SetElsewhere>
            ) : (
              input(
                "capacity",
                "Capacity (optional)",
                {
                  type: "number",
                  inputMode: "numeric",
                  min: 1,
                  max: SETTINGS_LIMITS.capacity,
                },
                "Empty: no limit. Only accepted registrations take places, and a team takes one."
              )
            )}
            <Toggle
              id={idOf("waitlist")}
              label="Waitlist when full"
              hint={
                draft.waitlist
                  ? "When the places are taken, people can join the waitlist. Organizers promote them in order."
                  : "When the places are taken, the page says so and takes nobody else."
              }
              checked={draft.waitlist}
              disabled={locked}
              onChange={(waitlist) => set({ waitlist })}
            />
            {choose(
              "acceptance",
              "Acceptance",
              [
                ["automatic", "Automatic: accepted while places remain"],
                ["manual", "Reviewed: organizers accept each registration"],
              ],
              draft.acceptance === "manual"
                ? "The form says that the organizers review each registration. Accept or decline them under Responses."
                : "People are told at once that they are registered."
            )}
          </EditorSection>

          <EditorSection title="After someone registers">
            {text(
              "confirmationEn",
              "Confirmation message in English",
              SETTINGS_LIMITS.confirmation,
              { rows: "min-h-20" }
            )}
            {text(
              "confirmationAr",
              "Confirmation message in Arabic",
              SETTINGS_LIMITS.confirmation,
              { rows: "min-h-20" }
            )}
            <FormDescription className="-mt-2 max-w-prose">
              Where it appears: on the page, once, right after the person
              registers, under “
              {draft.acceptance === "manual"
                ? "Your registration has been received"
                : "You’re registered"}
              ”. It is not emailed
              {form.abilities.communications ? (
                <>
                  ; write the confirmation email under{" "}
                  <Link
                    href={
                      event
                        ? `/admin/events/${event.eventId}?tab=communications`
                        : `${base}/communications`
                    }
                    className={LINK}
                  >
                    Communications
                  </Link>
                </>
              ) : null}
              .
            </FormDescription>
            <Toggle
              id={idOf("allowEdit")}
              label="Members may edit their answers"
              hint="While registration is open, on the page where they registered. Guests can't: they have no account."
              checked={draft.allowEdit}
              disabled={locked}
              onChange={(allowEdit) => set({ allowEdit })}
            />
            <Toggle
              id={idOf("allowWithdraw")}
              label="Members may withdraw"
              hint={
                event
                  ? "Until the event starts. Their place becomes free. Guests ask an organizer."
                  : "Their place becomes free. Guests ask an organizer."
              }
              checked={draft.allowWithdraw}
              disabled={locked}
              onChange={(allowWithdraw) => set({ allowWithdraw })}
            />
          </EditorSection>

          {event ? null : (
            <EditorSection
              title="Activity and attendance"
              description="When and where it takes place: shown on the form's page and used in emails, reminders, check-in and certificates. Oman time."
            >
              <div className="grid gap-5 @lg:grid-cols-2">
                {date("activityStartsAt", "Starts (optional)")}
                {date("activityEndsAt", "Ends (optional)")}
              </div>
              {input("activityLocation", "Location (optional)", {
                maxLength: SETTINGS_LIMITS.location,
              })}
              <Toggle
                id={idOf("attendanceEnabled")}
                label="Take attendance"
                hint="Check people in with the live QR code, member passes or by hand on the Attendance tab."
                checked={draft.attendanceEnabled}
                disabled={locked}
                error={errors.attendanceEnabled}
                onChange={(attendanceEnabled) => set({ attendanceEnabled })}
              />
            </EditorSection>
          )}
        </form>

        <aside
          aria-label="Preview of the form"
          className={cn(
            "min-w-0 flex-col gap-3 @4xl/main:sticky @4xl/main:top-20 @4xl/main:flex @4xl/main:max-h-[calc(100dvh-6rem)]",
            view === "preview" ? "flex" : "hidden"
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              label="Preview language"
              value={language}
              onChange={setLanguage}
              options={[
                { value: "en", content: "English" },
                { value: "ar", content: <span lang="ar">العربية</span> },
              ]}
            />
            <SegmentedControl
              label="Preview stage"
              value={stage}
              onChange={setStage}
              options={[
                { value: "form", content: "The form" },
                { value: "after", content: "After registering" },
              ]}
            />
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain rounded-xl">
            <FormPreview
              key={language}
              {...preview}
              language={language}
              title={formHeading(draft, form.context, language)}
              description={{ en: draft.descriptionEn, ar: draft.descriptionAr }}
              confirmation={{
                en: draft.confirmationEn,
                ar: draft.confirmationAr,
              }}
              phoneMode={event ? form.state.phoneMode : draft.phoneMode}
              acceptance={draft.acceptance}
              audience={draft.audience}
              after={stage === "after"}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {event
              ? "As on the event's page, with the settings as they are now, saved or not."
              : "As on the form's page, with the settings as they are now, saved or not."}
            {!form.published
              ? " Its questions are not published yet."
              : unpublished
                ? " Questions as published: the builder has newer ones."
                : ""}
          </p>
        </aside>
      </div>

      <div className="flex max-w-3xl flex-col divide-y border-t *:py-8 *:last:pb-0">
        <FormCopies form={form} templateOwners={templateOwners} />
        {event ? null : (
          <FormRemoval form={form} onChanged={() => router.refresh()} />
        )}
      </div>
    </div>
  );
}
