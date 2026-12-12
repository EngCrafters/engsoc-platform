"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { BidiText, EventDescription } from "@/components/event-description";
import { CopyTeammates } from "@/components/forms/copy-teammates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { shownText } from "@/lib/events/description";
import {
  ANSWER_MESSAGES,
  checkAnswers,
  isQuestion,
  localized,
  pages,
  visibleItems,
  type Item,
  type Language,
  type Participation,
  type Structure,
} from "@/lib/forms/structure";
import type {
  Acceptance,
  Audience,
  ParticipationMode,
  PhoneMode,
  TeamMembers,
} from "@/lib/forms/types";
import { cn } from "@/lib/utils";

// The registration form as people see it (ADR 0046, 0053), for the builder, the form's settings,
// templates and imports: its title and introduction, pages, conditional questions, the team, the
// same answer rules as the database, and what follows a registration. Nothing is sent.

// The website's own words (its registration-forms dictionary).
const T = {
  en: {
    heading: "Registration",
    details: "Your details",
    members:
      "Only Society members can register: they sign in, and their name and email come from their profile.",
    review: "The organizers review each registration before accepting it.",
    teams: (min: number, max: number) => `Teams of ${min}–${max} people.`,
    name: "Full name",
    email: "Email",
    phone: "Phone number",
    phoneHelp: "Include the country code, for example +968.",
    optional: "optional",
    asWho: "How are you taking part?",
    individual: "On my own",
    team: "As a team",
    teamTitle: "Your team",
    teamName: "Team name",
    teammate: (n: number) => `Teammate ${n}`,
    addMember: "Add a teammate",
    remove: "Remove",
    memberName: "Name",
    memberEmail: "Email",
    teamMembersOnly:
      "Every teammate must be a Society member: use the email address of their membership.",
    teamSize: (min: number, max: number) =>
      `A team has ${min}–${max} people, counting you. Add your teammates below.`,
    next: "Next",
    back: "Back",
    submit: "Submit registration",
    confirmed: "You’re registered.",
    pending:
      "Your registration has been received. The organizers will review it.",
    again: "Back to the form",
    nothingSent: "Preview: nothing was sent.",
    yes: "Yes",
    no: "No",
    choose: "Choose…",
    page: (n: number, of: number) => `Page ${n} of ${of}`,
    file: "PDF, JPG or PNG, up to 4 MB.",
  },
  ar: {
    heading: "التسجيل",
    details: "بياناتك",
    members:
      "التسجيل لأعضاء الجماعة فقط: يسجّلون الدخول، ويؤخذ الاسم والبريد الإلكتروني من ملفاتهم.",
    review: "يراجع المنظمون كل تسجيل قبل قبوله.",
    teams: (min: number, max: number) => `فرق من ${min} إلى ${max} أشخاص.`,
    name: "الاسم الكامل",
    email: "البريد الإلكتروني",
    phone: "رقم الهاتف",
    phoneHelp: "أدخل رمز الدولة، مثل \u200e+968.",
    optional: "اختياري",
    asWho: "كيف ستشارك؟",
    individual: "بمفردي",
    team: "ضمن فريق",
    teamTitle: "فريقك",
    teamName: "اسم الفريق",
    teammate: (n: number) => `الزميل ${n}`,
    addMember: "إضافة زميل",
    remove: "إزالة",
    memberName: "الاسم",
    memberEmail: "البريد الإلكتروني",
    teamMembersOnly:
      "يجب أن يكون كل زميل في الفريق عضوًا في الجماعة: استخدم البريد الإلكتروني المسجّل في عضويته.",
    teamSize: (min: number, max: number) =>
      `يضم الفريق من ${min} إلى ${max} أشخاص، وأنت منهم. أضف زملاءك أدناه.`,
    next: "التالي",
    back: "السابق",
    submit: "إرسال التسجيل",
    confirmed: "تم تسجيلك.",
    pending: "تم استلام تسجيلك، وسيراجعه المنظمون.",
    again: "العودة إلى النموذج",
    nothingSent: "معاينة: لم يُرسل شيء.",
    yes: "نعم",
    no: "لا",
    choose: "اختر…",
    page: (n: number, of: number) => `الصفحة ${n} من ${of}`,
    file: "PDF أو JPG أو PNG، بحد أقصى 4 ميغابايت.",
  },
} as const;

type Text = { en?: string | null; ar?: string | null } | undefined;

/** A label the organizers wrote: in this language or, where it is missing, the other one. */
function Label({ text, language }: { text: Text; language: Language }) {
  const shown = shownText(text ?? {}, language);
  if (!shown) return "—";
  return (
    <BidiText text={shown.text} around={language === "ar" ? "rtl" : "ltr"} />
  );
}

/** Longer text they wrote, with its paragraphs, lists and links. */
function Prose({
  text,
  language,
  id,
  className,
}: {
  text: Text;
  language: Language;
  id?: string;
  className?: string;
}) {
  const shown = shownText(text ?? {}, language);
  return shown ? (
    <div id={id}>
      <EventDescription
        text={shown.text}
        typedIn={shown.language}
        className={className}
      />
    </div>
  ) : null;
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-medium">
      {label}
      {children}
    </label>
  );
}

export type FormPreviewProps = {
  structure: Structure;
  language: Language;
  /** The heading; without one, the website's own ("Registration"). */
  title: string;
  description: { en?: string; ar?: string };
  confirmation?: { en?: string; ar?: string };
  participation: ParticipationMode;
  teamMin: number | null;
  teamMax: number | null;
  teamMembers?: TeamMembers;
  phoneMode: PhoneMode;
  acceptance?: Acceptance;
  audience?: Audience;
  /** Shows what follows a registration instead of the form. */
  after?: boolean;
  /** What the event or the form is called, in the text a team leader copies. */
  name?: string;
};

export function FormPreview({
  structure,
  language,
  title,
  description,
  confirmation,
  participation,
  teamMin,
  teamMax,
  teamMembers = "anyone",
  phoneMode,
  acceptance = "automatic",
  audience = "anyone",
  after = false,
  name,
}: FormPreviewProps) {
  const t = T[language];
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [choice, setChoice] = useState<Participation | null>(null);
  const [added, setAdded] = useState<{ name: string; email: string }[]>([]);
  const [page, setPage] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const who: Participation =
    participation === "either" ? (choice ?? "individual") : participation;
  const min = teamMin ?? 2;
  const max = teamMax ?? 5;
  // As on the website, the form starts with the smallest team's rows.
  const members = [
    ...added,
    ...Array.from({ length: Math.max(0, min - 1 - added.length) }, () => ({
      name: "",
      email: "",
    })),
  ];
  const shown = useMemo(
    () => visibleItems(structure, answers, who),
    [structure, answers, who]
  );
  const allPages = pages(structure);
  const at = Math.min(page, allPages.length - 1);
  const current = allPages[at] ?? [];
  const last = at >= allPages.length - 1;

  const set = (id: string, value: unknown) => {
    setAnswers((a) => ({ ...a, [id]: value }));
    setErrors((e) => {
      const { [id]: _gone, ...rest } = e;
      void _gone;
      return rest;
    });
  };

  function validate(items: Item[] | null) {
    const result = checkAnswers(structure, who, answers);
    const ids = items ? new Set(items.map((i) => i.id)) : null;
    const next: Record<string, string> = {};
    for (const p of result.problems)
      if (p.question && (!ids || ids.has(p.question)))
        next[p.question] = ANSWER_MESSAGES[p.code][language];
    if (participation === "either" && !choice)
      next.participation = ANSWER_MESSAGES.required[language];
    if (who === "team" && (!items || last)) {
      const size = members.length + 1;
      if (size < min || size > max)
        next.team = ANSWER_MESSAGES.team_size[language];
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  const notes = [
    acceptance === "manual" ? t.review : "",
    participation !== "individual" && teamMin && teamMax
      ? t.teams(teamMin, teamMax)
      : "",
  ].filter(Boolean);
  const finished = after || done;

  return (
    <div
      dir={language === "ar" ? "rtl" : "ltr"}
      lang={language}
      className="@container flex flex-col gap-6 rounded-xl border bg-background p-5"
    >
      <header className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold">
          {title.trim() ? (
            <BidiText
              text={title.trim()}
              around={language === "ar" ? "rtl" : "ltr"}
            />
          ) : (
            t.heading
          )}
        </h2>
        <Prose
          text={description}
          language={language}
          className="text-sm text-muted-foreground"
        />
        {notes.length ? (
          <p className="text-sm text-muted-foreground">{notes.join(" ")}</p>
        ) : null}
      </header>
      {finished ? (
        <div className="flex flex-col gap-4">
          <div
            role="status"
            className="flex items-start gap-3 rounded-lg border bg-muted/40 p-4"
          >
            <Check
              aria-hidden="true"
              className="mt-0.5 size-5 shrink-0 rounded-full border p-0.5"
            />
            <div className="flex min-w-0 flex-col gap-2 text-sm">
              <p className="font-medium">
                {acceptance === "manual" ? t.pending : t.confirmed}
              </p>
              <Prose text={confirmation} language={language} />
            </div>
          </div>
          {after ? null : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">{t.nothingSent}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setDone(false);
                  setPage(0);
                }}
              >
                {t.again}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <>
          {allPages.length > 1 ? (
            <p className="text-xs text-muted-foreground">
              {t.page(at + 1, allPages.length)}
            </p>
          ) : null}
          {at === 0 ? (
            <fieldset className="flex flex-col gap-3">
              <legend className="mb-3 font-semibold">{t.details}</legend>
              {audience === "members" ? (
                <p className="text-sm text-muted-foreground">{t.members}</p>
              ) : null}
              <div className="grid gap-4 @lg:grid-cols-2">
                {audience === "anyone" ? (
                  <>
                    <Labelled label={t.name}>
                      <Input autoComplete="off" className="h-10" />
                    </Labelled>
                    <Labelled label={t.email}>
                      <Input
                        type="email"
                        dir="ltr"
                        autoComplete="off"
                        className="h-10"
                      />
                    </Labelled>
                  </>
                ) : null}
                {phoneMode === "required" ||
                (phoneMode === "optional" && audience === "anyone") ? (
                  <Labelled
                    label={
                      phoneMode === "required"
                        ? t.phone
                        : `${t.phone} (${t.optional})`
                    }
                  >
                    <Input
                      type="tel"
                      dir="ltr"
                      autoComplete="off"
                      placeholder="+968 9123 4567"
                      className="h-10"
                    />
                    <span className="text-xs font-normal text-muted-foreground">
                      {t.phoneHelp}
                    </span>
                  </Labelled>
                ) : null}
              </div>
            </fieldset>
          ) : null}
          {at === 0 && participation === "either" ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 font-semibold">{t.asWho}</legend>
              <div className="flex flex-wrap gap-4 text-sm">
                {(["individual", "team"] as const).map((p) => (
                  <label key={p} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="preview-participation"
                      className="accent-foreground"
                      checked={choice === p}
                      onChange={() => {
                        setChoice(p);
                        setErrors({});
                      }}
                    />
                    {t[p]}
                  </label>
                ))}
              </div>
              {errors.participation ? (
                <p className="text-sm text-destructive">
                  {errors.participation}
                </p>
              ) : null}
            </fieldset>
          ) : null}
          {at === 0 && who === "team" ? (
            <fieldset className="flex flex-col gap-4">
              <legend className="mb-3 font-semibold">{t.teamTitle}</legend>
              <Labelled label={t.teamName}>
                <Input autoComplete="off" className="h-10" />
              </Labelled>
              <div className="flex flex-col items-start gap-2">
                <p className="text-sm text-muted-foreground">
                  {t.teamSize(min, max)}
                </p>
                {teamMembers === "members" ? (
                  <p className="text-sm text-muted-foreground">
                    {t.teamMembersOnly}
                  </p>
                ) : null}
                <CopyTeammates
                  name={name?.trim() || title.trim() || t.heading}
                  structure={structure}
                  participation={participation}
                  teamMin={teamMin}
                  teamMax={teamMax}
                  teamMembers={teamMembers}
                  language={language}
                />
              </div>
              {members.map((m, i) => (
                <div
                  key={i}
                  role="group"
                  aria-label={t.teammate(i + 1)}
                  className="flex flex-col gap-2 border-t pt-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium">{t.teammate(i + 1)}</p>
                    {members.length > min - 1 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setAdded(members.filter((_, j) => j !== i))
                        }
                      >
                        {t.remove}
                      </Button>
                    ) : null}
                  </div>
                  <div className="grid gap-3 @lg:grid-cols-2">
                    {(["name", "email"] as const).map((key) => (
                      <Labelled
                        key={key}
                        label={key === "name" ? t.memberName : t.memberEmail}
                      >
                        <Input
                          dir={key === "email" ? "ltr" : undefined}
                          className="h-10"
                          value={m[key]}
                          onChange={(e) =>
                            setAdded(
                              members.map((x, j) =>
                                j === i ? { ...x, [key]: e.target.value } : x
                              )
                            )
                          }
                        />
                      </Labelled>
                    ))}
                  </div>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                className="self-start"
                disabled={members.length + 1 >= max}
                onClick={() => setAdded([...members, { name: "", email: "" }])}
              >
                {t.addMember}
              </Button>
              {errors.team ? (
                <p className="text-sm text-destructive">{errors.team}</p>
              ) : null}
            </fieldset>
          ) : null}
          {current
            .filter((item) => shown.has(item.id))
            .map((item) => (
              <PreviewItem
                key={item.id}
                item={item}
                language={language}
                value={answers[item.id]}
                error={errors[item.id]}
                onChange={(v) => set(item.id, v)}
              />
            ))}
          <footer className="flex flex-wrap items-center gap-2">
            {at > 0 ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => setPage(at - 1)}
              >
                {t.back}
              </Button>
            ) : null}
            <Button
              type="button"
              onClick={() => {
                if (!last) {
                  if (validate(current)) setPage(at + 1);
                } else setDone(validate(null));
              }}
            >
              {last ? t.submit : t.next}
            </Button>
          </footer>
        </>
      )}
    </div>
  );
}

function PreviewItem({
  item,
  language,
  value,
  error,
  onChange,
}: {
  item: Item;
  language: Language;
  value: unknown;
  error?: string;
  onChange: (value: unknown) => void;
}) {
  const t = T[language];
  if (item.type === "section")
    return (
      <div className="flex flex-col gap-1 border-t pt-5">
        <h3 className="font-semibold">
          <Label text={item.label} language={language} />
        </h3>
        <Prose
          text={item.help}
          language={language}
          className="gap-2 text-sm text-muted-foreground"
        />
      </div>
    );
  if (item.type === "description")
    return (
      <div className="flex flex-col gap-1">
        {localized(item.label, language) ? (
          <p className="font-medium">
            <Label text={item.label} language={language} />
          </p>
        ) : null}
        <Prose text={item.help} language={language} className="gap-2 text-sm" />
      </div>
    );
  if (!isQuestion(item.type)) return null;
  const id = `preview-${item.id}`;
  const grouped = ["single_choice", "multiple_choice", "yes_no"].includes(
    item.type
  );
  const heading = (
    <span id={`${id}-label`} className="text-sm font-medium">
      <Label text={item.label} language={language} />
      {item.required ? (
        <span className="text-destructive"> *</span>
      ) : (
        <span className="font-normal text-muted-foreground">
          {" "}
          ({t.optional})
        </span>
      )}
    </span>
  );
  const help = localized(item.help, language);
  const described = help || item.type === "file" ? `${id}-help` : undefined;
  const option = (
    type: "radio" | "checkbox",
    key: string,
    text: ReactNode,
    checked: boolean,
    choose: (on: boolean) => void
  ) => (
    <label key={key} className="flex items-start gap-2">
      <input
        type={type}
        name={id}
        className="mt-0.5 accent-foreground"
        checked={checked}
        onChange={(e) => choose(e.target.checked)}
      />
      <span>{text}</span>
    </label>
  );
  const choices = (item.options ?? []).map((o) => ({
    id: o.id,
    text: <Label text={o.label} language={language} />,
  }));
  const picked = Array.isArray(value) ? (value as string[]) : [];
  const field = (() => {
    switch (item.type) {
      case "long_text":
        return (
          <Textarea
            id={id}
            value={String(value ?? "")}
            onChange={(e) => onChange(e.target.value)}
            rows={4}
            aria-describedby={described}
          />
        );
      case "dropdown":
        return (
          <select
            id={id}
            className="h-10 w-full rounded-md border bg-background px-3 text-sm"
            value={String(value ?? "")}
            onChange={(e) => onChange(e.target.value || undefined)}
            aria-describedby={described}
          >
            <option value="">{t.choose}</option>
            {item.options?.map((o) => (
              <option key={o.id} value={o.id}>
                {localized(o.label, language) || "—"}
              </option>
            ))}
          </select>
        );
      case "single_choice":
        return choices.map((o) =>
          option("radio", o.id, o.text, value === o.id, () => onChange(o.id))
        );
      case "multiple_choice":
        return choices.map((o) =>
          option("checkbox", o.id, o.text, picked.includes(o.id), (on) =>
            onChange(on ? [...picked, o.id] : picked.filter((p) => p !== o.id))
          )
        );
      case "yes_no":
        return ([true, false] as const).map((v) =>
          option("radio", String(v), v ? t.yes : t.no, value === v, () =>
            onChange(v)
          )
        );
      case "consent":
        return option("checkbox", item.id, heading, value === true, onChange);
      case "file":
        return (
          <Input
            id={id}
            type="file"
            className="h-10"
            accept={(item.validation?.types ?? ["pdf", "image"])
              .map((k) =>
                k === "pdf" ? "application/pdf" : "image/jpeg,image/png"
              )
              .join(",")}
            aria-describedby={described}
            onChange={(e) =>
              onChange(e.target.files?.length ? crypto.randomUUID() : undefined)
            }
          />
        );
      default: {
        const { type } = item;
        const bound = (limit: unknown) =>
          type === "date" && typeof limit === "string" ? limit : undefined;
        return (
          <Input
            id={id}
            type={
              type === "email" || type === "number" || type === "date"
                ? type
                : type === "phone"
                  ? "tel"
                  : "text"
            }
            dir={type === "short_text" ? undefined : "ltr"}
            className="h-10"
            min={bound(item.validation?.min)}
            max={bound(item.validation?.max)}
            value={value === undefined ? "" : String(value)}
            onChange={(e) =>
              onChange(
                type !== "number"
                  ? e.target.value
                  : e.target.value === ""
                    ? undefined
                    : Number(e.target.value)
              )
            }
            aria-describedby={described}
          />
        );
      }
    }
  })();
  return (
    <div
      role={grouped ? "group" : undefined}
      aria-labelledby={grouped ? `${id}-label` : undefined}
      className="flex flex-col gap-1.5"
    >
      {item.type === "consent" ? null : grouped ? (
        heading
      ) : (
        <label htmlFor={id}>{heading}</label>
      )}
      {help ? (
        <Prose
          id={described}
          text={item.help}
          language={language}
          className="gap-1 text-xs text-muted-foreground"
        />
      ) : item.type === "file" ? (
        <p id={described} className="text-xs text-muted-foreground">
          {t.file}
        </p>
      ) : null}
      {grouped || item.type === "consent" ? (
        <div
          className={cn(
            "flex gap-2 text-sm",
            item.type === "yes_no" ? "flex-wrap gap-x-5" : "flex-col"
          )}
        >
          {field}
        </div>
      ) : (
        field
      )}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
