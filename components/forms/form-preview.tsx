"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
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
import type { ParticipationMode, PhoneMode } from "@/lib/forms/types";

// The registration form as people see it (ADR 0046), for the builder's preview: pages, conditional
// questions and sections, the team, and the same answer rules as the database. Nothing is sent.

const T = {
  en: {
    name: "Full name",
    email: "Email",
    phone: "Phone (international format)",
    asWho: "Registering as",
    individual: "An individual",
    team: "A team",
    teamName: "Team name",
    members: "Other team members",
    addMember: "Add a member",
    remove: "Remove",
    memberName: "Name",
    memberEmail: "Email",
    teamSize: (min: number, max: number) =>
      `Teams have ${min} to ${max} people, you included.`,
    next: "Next",
    back: "Back",
    check: "Check my answers",
    ok: "Everything is answered as the form requires. (Preview: nothing was sent.)",
    yes: "Yes",
    no: "No",
    choose: "Choose…",
    required: "Required",
    page: (n: number, of: number) => `Page ${n} of ${of}`,
    file: "Choose a PDF, JPEG or PNG of at most 4 MB",
  },
  ar: {
    name: "الاسم الكامل",
    email: "البريد الإلكتروني",
    phone: "الهاتف (بالصيغة الدولية)",
    asWho: "التسجيل بصفتك",
    individual: "فردًا",
    team: "فريقًا",
    teamName: "اسم الفريق",
    members: "أعضاء الفريق الآخرون",
    addMember: "إضافة عضو",
    remove: "إزالة",
    memberName: "الاسم",
    memberEmail: "البريد الإلكتروني",
    teamSize: (min: number, max: number) =>
      `يضم الفريق من ${min} إلى ${max} أشخاص، بمن فيهم أنت.`,
    next: "التالي",
    back: "السابق",
    check: "تحقق من إجاباتي",
    ok: "كل الإجابات مستوفاة كما يتطلب النموذج. (معاينة: لم يُرسل شيء.)",
    yes: "نعم",
    no: "لا",
    choose: "اختر…",
    required: "مطلوب",
    page: (n: number, of: number) => `الصفحة ${n} من ${of}`,
    file: "اختر ملف PDF أو JPEG أو PNG بحجم 4 ميغابايت كحد أقصى",
  },
} as const;

export function FormPreview({
  structure,
  language,
  title,
  description,
  participation,
  teamMin,
  teamMax,
  phoneMode,
}: {
  structure: Structure;
  language: Language;
  title: string;
  description: string;
  participation: ParticipationMode;
  teamMin: number | null;
  teamMax: number | null;
  phoneMode: PhoneMode;
}) {
  const t = T[language];
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [choice, setChoice] = useState<Participation | null>(
    participation === "either" ? null : participation
  );
  const [members, setMembers] = useState<{ name: string; email: string }[]>([]);
  const [page, setPage] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const who: Participation = choice ?? "individual";
  const shown = useMemo(
    () => visibleItems(structure, answers, who),
    [structure, answers, who]
  );
  const allPages = pages(structure);
  const current = allPages[Math.min(page, allPages.length - 1)] ?? [];
  const last = page >= allPages.length - 1;

  const set = (id: string, value: unknown) => {
    setAnswers((a) => ({ ...a, [id]: value }));
    setErrors((e) => {
      const { [id]: _gone, ...rest } = e;
      void _gone;
      return rest;
    });
    setDone(false);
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
      if (teamMin && teamMax && (size < teamMin || size > teamMax))
        next.team = ANSWER_MESSAGES.team_size[language];
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  return (
    <div
      dir={language === "ar" ? "rtl" : "ltr"}
      lang={language}
      className="flex flex-col gap-5 rounded-xl border bg-background p-5"
    >
      <header className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold">{title || "—"}</h2>
        {description ? (
          <p className="text-sm whitespace-pre-line text-muted-foreground">
            {description}
          </p>
        ) : null}
      </header>
      {page === 0 ? (
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="sr-only">{t.name}</legend>
          <label className="flex flex-col gap-1 text-sm">
            {t.name}
            <Input autoComplete="off" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t.email}
            <Input type="email" dir="ltr" autoComplete="off" />
          </label>
          {phoneMode !== "hidden" ? (
            <label className="flex flex-col gap-1 text-sm">
              {t.phone}
              {phoneMode === "required" ? ` · ${t.required}` : ""}
              <Input type="tel" dir="ltr" placeholder="+968…" />
            </label>
          ) : null}
        </fieldset>
      ) : null}
      {page === 0 && participation === "either" ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t.asWho}</legend>
          <div className="flex gap-4 text-sm">
            {(["individual", "team"] as const).map((p) => (
              <label key={p} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="preview-participation"
                  checked={choice === p}
                  onChange={() => setChoice(p)}
                />
                {t[p]}
              </label>
            ))}
          </div>
          {errors.participation ? (
            <p className="text-sm text-destructive">{errors.participation}</p>
          ) : null}
        </fieldset>
      ) : null}
      {page === 0 && who === "team" && participation !== "individual" ? (
        <fieldset className="flex flex-col gap-3 rounded-lg border p-3">
          <legend className="px-1 text-sm font-medium">{t.team}</legend>
          <label className="flex flex-col gap-1 text-sm">
            {t.teamName}
            <Input />
          </label>
          <p className="text-xs text-muted-foreground">
            {t.teamSize(teamMin ?? 2, teamMax ?? 5)}
          </p>
          {members.map((m, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <Input
                aria-label={`${t.memberName} ${i + 2}`}
                value={m.name}
                onChange={(e) =>
                  setMembers((list) =>
                    list.map((x, j) =>
                      j === i ? { ...x, name: e.target.value } : x
                    )
                  )
                }
              />
              <Input
                aria-label={`${t.memberEmail} ${i + 2}`}
                dir="ltr"
                value={m.email}
                onChange={(e) =>
                  setMembers((list) =>
                    list.map((x, j) =>
                      j === i ? { ...x, email: e.target.value } : x
                    )
                  )
                }
              />
              <Button
                type="button"
                variant="ghost"
                onClick={() =>
                  setMembers((list) => list.filter((_, j) => j !== i))
                }
              >
                {t.remove}
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={members.length + 1 >= (teamMax ?? 5)}
            onClick={() =>
              setMembers((list) => [...list, { name: "", email: "" }])
            }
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
      {done ? (
        <p role="status" className="rounded-md bg-muted p-3 text-sm">
          {t.ok}
        </p>
      ) : null}
      <footer className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {allPages.length > 1 ? t.page(page + 1, allPages.length) : ""}
        </span>
        <div className="flex gap-2">
          {page > 0 ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setPage((p) => p - 1)}
            >
              {t.back}
            </Button>
          ) : null}
          {!last ? (
            <Button
              type="button"
              onClick={() => {
                if (validate(current)) setPage((p) => p + 1);
              }}
            >
              {t.next}
            </Button>
          ) : (
            <Button type="button" onClick={() => setDone(validate(null))}>
              {t.check}
            </Button>
          )}
        </div>
      </footer>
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
  const label = localized(item.label, language);
  const help = localized(item.help, language);
  if (item.type === "section")
    return (
      <div className="flex flex-col gap-1 border-t pt-4">
        <h3 className="text-lg font-semibold">{label}</h3>
        {help ? (
          <p className="text-sm whitespace-pre-line text-muted-foreground">
            {help}
          </p>
        ) : null}
      </div>
    );
  if (item.type === "description")
    return (
      <div className="flex flex-col gap-1">
        {label ? <p className="font-medium">{label}</p> : null}
        <p className="text-sm whitespace-pre-line">{help}</p>
      </div>
    );
  if (!isQuestion(item.type)) return null;
  const id = `preview-${item.id}`;
  const heading = (
    <span className="text-sm font-medium">
      {label || "—"}
      {item.required ? <span className="text-destructive"> *</span> : null}
    </span>
  );
  const field = (() => {
    switch (item.type) {
      case "long_text":
        return (
          <Textarea
            id={id}
            value={String(value ?? "")}
            onChange={(e) => onChange(e.target.value)}
            rows={4}
          />
        );
      case "number":
        return (
          <Input
            id={id}
            type="number"
            dir="ltr"
            value={value === undefined ? "" : String(value)}
            onChange={(e) =>
              onChange(
                e.target.value === "" ? undefined : Number(e.target.value)
              )
            }
          />
        );
      case "date":
        return (
          <Input
            id={id}
            type="date"
            dir="ltr"
            min={
              typeof item.validation?.min === "string"
                ? item.validation.min
                : undefined
            }
            max={
              typeof item.validation?.max === "string"
                ? item.validation.max
                : undefined
            }
            value={String(value ?? "")}
            onChange={(e) => onChange(e.target.value)}
          />
        );
      case "dropdown":
        return (
          <select
            id={id}
            className="h-9 rounded-md border bg-background px-3 text-sm"
            value={String(value ?? "")}
            onChange={(e) => onChange(e.target.value || undefined)}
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
        return (
          <div className="flex flex-col gap-1.5 text-sm">
            {item.options?.map((o) => (
              <label key={o.id} className="flex items-center gap-2">
                <input
                  type="radio"
                  name={id}
                  checked={value === o.id}
                  onChange={() => onChange(o.id)}
                />
                {localized(o.label, language) || "—"}
              </label>
            ))}
          </div>
        );
      case "multiple_choice": {
        const picked = Array.isArray(value) ? (value as string[]) : [];
        return (
          <div className="flex flex-col gap-1.5 text-sm">
            {item.options?.map((o) => (
              <label key={o.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={picked.includes(o.id)}
                  onChange={(e) =>
                    onChange(
                      e.target.checked
                        ? [...picked, o.id]
                        : picked.filter((p) => p !== o.id)
                    )
                  }
                />
                {localized(o.label, language) || "—"}
              </label>
            ))}
          </div>
        );
      }
      case "yes_no":
        return (
          <div className="flex gap-4 text-sm">
            {([true, false] as const).map((v) => (
              <label key={String(v)} className="flex items-center gap-2">
                <input
                  type="radio"
                  name={id}
                  checked={value === v}
                  onChange={() => onChange(v)}
                />
                {v ? t.yes : t.no}
              </label>
            ))}
          </div>
        );
      case "consent":
        return (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={value === true}
              onChange={(e) => onChange(e.target.checked)}
            />
            <span>{label}</span>
          </label>
        );
      case "file":
        return (
          <Input
            id={id}
            type="file"
            accept={(item.validation?.types ?? ["pdf", "image"])
              .map((k) =>
                k === "pdf" ? "application/pdf" : "image/jpeg,image/png"
              )
              .join(",")}
            aria-describedby={`${id}-help`}
            onChange={(e) =>
              onChange(e.target.files?.length ? crypto.randomUUID() : undefined)
            }
          />
        );
      default:
        return (
          <Input
            id={id}
            type={
              item.type === "email"
                ? "email"
                : item.type === "phone"
                  ? "tel"
                  : "text"
            }
            dir={
              item.type === "email" || item.type === "phone" ? "ltr" : undefined
            }
            value={String(value ?? "")}
            onChange={(e) => onChange(e.target.value)}
          />
        );
    }
  })();
  return (
    <div className="flex flex-col gap-1.5">
      {item.type === "consent" ? (
        item.required ? (
          <span className="text-xs text-muted-foreground">{t.required}</span>
        ) : null
      ) : ["single_choice", "multiple_choice", "yes_no"].includes(item.type) ? (
        heading
      ) : (
        <label htmlFor={id}>{heading}</label>
      )}
      {help ? (
        <p
          id={`${id}-help`}
          className="text-xs whitespace-pre-line text-muted-foreground"
        >
          {help}
        </p>
      ) : item.type === "file" ? (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {t.file}
        </p>
      ) : null}
      {field}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
