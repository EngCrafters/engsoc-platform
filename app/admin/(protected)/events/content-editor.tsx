"use client";

import { useDeferredValue, useRef } from "react";
import {
  Bold,
  Eye,
  Heading,
  Link as LinkIcon,
  List,
  ListOrdered,
  PencilLine,
  type LucideIcon,
} from "lucide-react";
import { EditorSection } from "@/components/admin/editor-section";
import { BidiText, EventDescription } from "@/components/event-description";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FormField, FormMessage } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import type { EventDraft } from "@/lib/admin-events/draft";
import {
  EVENT_LIMITS,
  type EventFieldErrors,
} from "@/lib/admin-events/validation";
import {
  bold,
  link,
  selectedLines,
  toggleBullets,
  toggleHeading,
  toggleNumbers,
} from "@/lib/events/description-format";
import {
  shownText,
  textLanguage,
  type DescriptionLanguage,
} from "@/lib/events/description";
import { cn } from "@/lib/utils";

export type ContentView = {
  language: DescriptionLanguage | "both";
  /** On a narrow screen, writing and preview take turns; on a wide one both are shown. */
  pane: "write" | "preview";
};

type Content = Pick<
  EventDraft,
  "titleEn" | "titleAr" | "descriptionEn" | "descriptionAr"
>;

const LANGUAGES = {
  en: {
    name: "English",
    dir: "ltr",
    title: "titleEn",
    description: "descriptionEn",
    titleId: "event-title-en",
    descriptionId: "event-description-en",
    titleLabel: "English Title",
    descriptionLabel: "English Description",
    samples: { bold: "bold text", link: "link text" },
  },
  ar: {
    name: "العربية",
    dir: "rtl",
    title: "titleAr",
    description: "descriptionAr",
    titleId: "event-title-ar",
    descriptionId: "event-description-ar",
    titleLabel: "Arabic Title — عنوان الفعالية",
    descriptionLabel: "Arabic Description — وصف الفعالية",
    samples: { bold: "نص غامق", link: "نص الرابط" },
  },
} as const;

/** Puts text where the cursor is, as typing would: undo works, and React sees the change. */
function insert(area: HTMLTextAreaElement, text: string) {
  area.focus();
  if (document.execCommand("insertText", false, text)) return;
  area.setRangeText(text, area.selectionStart, area.selectionEnd, "end");
  area.dispatchEvent(new Event("input", { bubbles: true }));
}

function Toolbar({
  language,
  area,
  disabled,
}: {
  language: DescriptionLanguage;
  area: React.RefObject<HTMLTextAreaElement | null>;
  disabled: boolean;
}) {
  const { samples, descriptionId } = LANGUAGES[language];
  const lines = (change: (lines: string[]) => string[]) => () => {
    const field = area.current;
    if (!field) return;
    const { from, to, lines } = selectedLines(
      field.value,
      field.selectionStart,
      field.selectionEnd
    );
    const next = change(lines).join("\n");
    field.setSelectionRange(from, to);
    insert(field, next);
    // Several lines stay selected, so another button can follow; one is ready for typing.
    field.setSelectionRange(
      lines.length > 1 ? from : from + next.length,
      from + next.length
    );
  };
  const words =
    (
      change: (selected: string) => {
        text: string;
        select: readonly [number, number] | null;
      }
    ) =>
    () => {
      const field = area.current;
      if (!field) return;
      const { selectionStart: start, selectionEnd: end } = field;
      const { text, select } = change(field.value.slice(start, end));
      insert(field, text);
      if (select) field.setSelectionRange(start + select[0], start + select[1]);
    };
  const buttons: { label: string; icon: LucideIcon; run: () => void }[] = [
    { label: "Heading", icon: Heading, run: lines(toggleHeading) },
    { label: "Bold", icon: Bold, run: words((s) => bold(s, samples.bold)) },
    { label: "Bulleted list", icon: List, run: lines(toggleBullets) },
    { label: "Numbered list", icon: ListOrdered, run: lines(toggleNumbers) },
    { label: "Link", icon: LinkIcon, run: words((s) => link(s, samples.link)) },
  ];
  return (
    <div
      role="group"
      aria-label={`Formatting for the ${language === "ar" ? "Arabic" : "English"} description`}
      className="flex gap-0.5"
    >
      {buttons.map(({ label, icon: Icon, run }) => (
        <Button
          key={label}
          type="button"
          variant="ghost"
          size="icon-sm"
          title={label}
          aria-label={label}
          aria-controls={descriptionId}
          disabled={disabled}
          // The text stays selected: a click must not take the focus from the field.
          onMouseDown={(press) => press.preventDefault()}
          onClick={run}
        >
          <Icon aria-hidden="true" />
        </Button>
      ))}
    </div>
  );
}

/** The title and description as the website shows them, with its fallback to the other language. */
function Preview({
  language,
  content,
  className,
}: {
  language: DescriptionLanguage;
  content: Content;
  className?: string;
}) {
  const { dir } = LANGUAGES[language];
  const title = shownText(
    { en: content.titleEn, ar: content.titleAr },
    language
  );
  const text = shownText(
    { en: content.descriptionEn, ar: content.descriptionAr },
    language
  );
  const other = language === "ar" ? "English" : "Arabic";
  return (
    <div
      role="region"
      aria-label={`Preview of the ${language === "ar" ? "Arabic" : "English"} page`}
      className={cn(
        "flex min-w-0 flex-col gap-4 rounded-lg border bg-muted/30 p-4 sm:p-5",
        className
      )}
    >
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Eye aria-hidden="true" className="size-3.5" />
        Preview
      </p>
      <div dir={dir} lang={language} className="flex flex-col gap-3">
        {title ? (
          <p className="text-xl font-semibold [overflow-wrap:anywhere]">
            <BidiText text={title.text} around={dir} />
          </p>
        ) : (
          <p className="text-xl font-semibold text-muted-foreground">
            {language === "ar" ? "عنوان الفعالية" : "Event title"}
          </p>
        )}
        {text ? (
          <EventDescription text={text.text} typedIn={text.language} />
        ) : (
          <p className="text-sm text-muted-foreground">
            {language === "ar"
              ? "يظهر الوصف هنا أثناء كتابته."
              : "The description appears here as you write it."}
          </p>
        )}
      </div>
      {text && text.language !== language ? (
        <p className="border-t pt-3 text-xs text-muted-foreground">
          Nothing is written in {language === "ar" ? "Arabic" : "English"} yet,
          so this page shows the {other} text and says so.
        </p>
      ) : null}
    </div>
  );
}

/** One language's title and description: Arabic is typed right to left, English left to right. */
function LanguagePanel({
  language,
  content,
  onChange,
  errors,
  disabled,
  view,
  onView,
}: {
  language: DescriptionLanguage;
  content: Content;
  onChange: (change: Partial<Content>) => void;
  errors: EventFieldErrors;
  disabled: boolean;
  view: ContentView;
  onView: (view: ContentView) => void;
}) {
  const l = LANGUAGES[language];
  const other = LANGUAGES[language === "ar" ? "en" : "ar"];
  const area = useRef<HTMLTextAreaElement>(null);
  // Typing stays quick in a long description: the preview follows a moment later.
  const shown = useDeferredValue(content);
  const title = content[l.title];
  const description = content[l.description];
  const titleError = errors[l.title];
  const descriptionError = errors[l.description];
  // Live events have Arabic text saved in the English fields: offer to put it in its place.
  const written = `${title}\n${description}`;
  const misplaced =
    !disabled &&
    written.trim() !== "" &&
    textLanguage(written, language) !== language;
  const canMove =
    !content[other.title].trim() && !content[other.description].trim();
  const otherName = language === "ar" ? "English" : "Arabic";
  return (
    <section
      aria-labelledby={`event-content-${language}`}
      hidden={view.language !== "both" && view.language !== language}
      className="@container min-w-0"
    >
      <h3
        id={`event-content-${language}`}
        lang={language}
        dir={l.dir}
        className="sr-only"
      >
        {l.name}
      </h3>
      <SegmentedControl
        label={`${language === "ar" ? "Arabic" : "English"}: write or preview`}
        value={view.pane}
        onChange={(pane) => onView({ ...view, pane })}
        className="mb-4 @4xl:hidden"
        options={[
          {
            value: "write",
            content: (
              <>
                <PencilLine aria-hidden="true" data-icon="inline-start" />
                Write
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
      <div className="grid gap-6 @4xl:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]">
        <div
          className={cn(
            "min-w-0 flex-col gap-5 @4xl:flex",
            view.pane === "write" ? "flex" : "hidden"
          )}
        >
          {misplaced ? (
            <Alert>
              <AlertTitle>
                This looks like {otherName} text in the{" "}
                {language === "ar" ? "Arabic" : "English"} fields
              </AlertTitle>
              <AlertDescription>
                Each page shows its own language first, so {otherName} text
                belongs in the {otherName} fields.
                {canMove ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-2 flex"
                    onClick={() => {
                      onChange({
                        [other.title]: title,
                        [other.description]: description,
                        [l.title]: "",
                        [l.description]: "",
                      });
                      onView({
                        ...view,
                        language: language === "ar" ? "en" : "ar",
                      });
                    }}
                  >
                    Move it to the {otherName} fields
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          <FormField
            htmlFor={l.titleId}
            label={l.titleLabel}
            error={titleError}
          >
            <Input
              id={l.titleId}
              name={l.title}
              lang={language}
              dir={l.dir}
              disabled={disabled}
              maxLength={EVENT_LIMITS.title}
              className="h-11 md:text-base"
              value={title}
              onChange={(input) => onChange({ [l.title]: input.target.value })}
              aria-invalid={titleError || errors.title ? true : undefined}
              aria-describedby={
                [
                  titleError && `${l.titleId}-error`,
                  errors.title && "event-title-error",
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
            />
          </FormField>
          <div className="grid gap-1.5">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <Label htmlFor={l.descriptionId}>{l.descriptionLabel}</Label>
              <Toolbar language={language} area={area} disabled={disabled} />
            </div>
            <Textarea
              ref={area}
              id={l.descriptionId}
              name={l.description}
              lang={language}
              dir={l.dir}
              disabled={disabled}
              value={description}
              onChange={(input) =>
                onChange({ [l.description]: input.target.value })
              }
              maxLength={EVENT_LIMITS.description}
              className="min-h-80 resize-y px-3.5 py-3 leading-relaxed md:text-[0.9375rem]"
              aria-invalid={
                descriptionError || errors.description ? true : undefined
              }
              aria-describedby={[
                descriptionError && `${l.descriptionId}-error`,
                errors.description && "event-description-error",
                "event-description-hint",
              ]
                .filter(Boolean)
                .join(" ")}
            />
            <div className="flex items-start justify-between gap-4">
              {descriptionError ? (
                <FormMessage id={`${l.descriptionId}-error`}>
                  {descriptionError}
                </FormMessage>
              ) : (
                <span />
              )}
              <p className="text-xs text-muted-foreground tabular-nums">
                <span className="sr-only">Characters used: </span>
                {description.length.toLocaleString("en-US")} /{" "}
                {EVENT_LIMITS.description.toLocaleString("en-US")}
              </p>
            </div>
          </div>
        </div>
        <Preview
          language={language}
          content={shown}
          className={cn(
            "@4xl:flex",
            view.pane === "preview" ? "flex" : "hidden"
          )}
        />
      </div>
    </section>
  );
}

/**
 * The event's title and description in English and Arabic (ADR 0050, 0053), one language at a time
 * across the page or both side by side. Both stay in the form whichever is shown, so switching keeps
 * what was typed. Either language may be left empty, but not both titles.
 */
export function ContentEditor({
  content,
  onChange,
  errors,
  disabled,
  view,
  onView,
}: {
  content: Content;
  onChange: (change: Partial<Content>) => void;
  errors: EventFieldErrors;
  disabled: boolean;
  view: ContentView;
  onView: (view: ContentView) => void;
}) {
  const state = {
    en: {
      written: Boolean(content.titleEn.trim() || content.descriptionEn.trim()),
      wrong: Boolean(errors.titleEn || errors.descriptionEn),
    },
    ar: {
      written: Boolean(content.titleAr.trim() || content.descriptionAr.trim()),
      wrong: Boolean(errors.titleAr || errors.descriptionAr),
    },
  };
  const tab = (language: DescriptionLanguage) => ({
    value: language,
    content: (
      <>
        <span lang={language}>{LANGUAGES[language].name}</span>
        {state[language].wrong ? (
          <span className="text-xs text-destructive">to correct</span>
        ) : !state[language].written ? (
          <span className="text-xs font-normal text-muted-foreground">
            empty
          </span>
        ) : null}
      </>
    ),
  });
  return (
    <EditorSection
      title="Title and description"
      description="What visitors read first. At least one title is required, and a published event needs a description in one language or both."
      actions={
        <SegmentedControl
          label="Language to edit"
          value={view.language}
          onChange={(language) => onView({ ...view, language })}
          options={[
            tab("en"),
            tab("ar"),
            {
              value: "both",
              content: "Side by side",
              className: "hidden @3xl/main:inline-flex",
            },
          ]}
        />
      }
    >
      <fieldset className="flex min-w-0 flex-col gap-4">
        <legend className="sr-only">Title and description</legend>
        {errors.title ? (
          <FormMessage id="event-title-error">{errors.title}</FormMessage>
        ) : null}
        {errors.description ? (
          <FormMessage id="event-description-error">
            {errors.description}
          </FormMessage>
        ) : null}
        <div
          className={cn(
            "grid gap-8",
            view.language === "both" && "@3xl/main:grid-cols-2"
          )}
        >
          {(["en", "ar"] as const).map((language) => (
            <LanguagePanel
              key={language}
              language={language}
              content={content}
              onChange={onChange}
              errors={errors}
              disabled={disabled}
              view={view}
              onView={onView}
            />
          ))}
        </div>
        <p
          id="event-description-hint"
          className="max-w-4xl text-xs text-muted-foreground"
        >
          Leave a blank line between paragraphs. Start a line with “1.” or “-”
          for a list, and end a short line with a colon for a heading, or use
          the buttons above the text. Paste https:// links as they are. HTML is
          shown as text. Where a language is empty, the website shows the other
          one.
        </p>
      </fieldset>
    </EditorSection>
  );
}
