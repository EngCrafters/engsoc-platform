"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import {
  ClipboardList,
  DoorOpen,
  ExternalLink,
  Mail,
  type LucideIcon,
} from "lucide-react";
import { EditorSection } from "@/components/admin/editor-section";
import { RegistrationState } from "@/components/forms/registration-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  FormDescription,
  FormField,
  FormMessage,
} from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { EventDraft } from "@/lib/admin-events/draft";
import {
  METHOD_INFO,
  registrationStatus,
} from "@/lib/admin-events/registration";
import { isEventPast } from "@/lib/admin-events/status";
import type { AdminEvent } from "@/lib/admin-events/types";
import {
  EVENT_DATE_RANGE,
  type EventFieldErrors,
} from "@/lib/admin-events/validation";
import {
  checkRegistrationEmail,
  checkRegistrationUrl,
  linkAdvice,
  NO_REGISTRATION,
  REGISTRATION_EMAIL_MAX,
  REGISTRATION_METHODS,
  REGISTRATION_URL_MAX,
  registrationSite,
  registrationSubject,
  type RegistrationMethod,
} from "@/lib/events/registration";
import { cn } from "@/lib/utils";

/** What the signed-in person may do with the event's form, in its committee. */
export type FormAccess = { view: boolean; edit: boolean; publish: boolean };

const ICONS: Record<RegistrationMethod, LucideIcon> = {
  internal: ClipboardList,
  external: ExternalLink,
  email: Mail,
  none: DoorOpen,
};

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** One of the four ways to register: a radio button drawn as a labelled choice. */
function MethodChoice({
  method,
  checked,
  saved,
  disabled,
  onChoose,
}: {
  method: RegistrationMethod;
  checked: boolean;
  saved: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  const Icon = ICONS[method];
  const { label, description } = METHOD_INFO[method];
  return (
    <label
      className={cn(
        "relative flex cursor-pointer gap-3 rounded-lg border p-3.5 transition-colors hover:bg-muted/50 has-checked:border-foreground has-checked:bg-muted/50 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
        disabled && "cursor-not-allowed opacity-60 hover:bg-transparent"
      )}
    >
      <input
        id={`event-method-${method}`}
        type="radio"
        name="registrationMethod"
        value={method}
        checked={checked}
        disabled={disabled}
        onChange={onChoose}
        className="mt-0.5 size-4 shrink-0 accent-foreground outline-none"
        aria-describedby={`event-method-${method}-about`}
      />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
          {label}
          {saved && !checked ? (
            <span className="text-xs font-normal text-muted-foreground">
              in use now
            </span>
          ) : null}
        </span>
        <span
          id={`event-method-${method}-about`}
          className="text-xs text-muted-foreground"
        >
          {description}
        </span>
      </span>
    </label>
  );
}

/** The saved event's registration as visitors find it, with the manual close and reopen. */
function StateRow({
  event,
  access,
}: {
  event: AdminEvent;
  access: FormAccess;
}) {
  const { registration, formId } = event;
  if (!registration) return null;
  const offered =
    access.publish &&
    formId &&
    !event.archivedAt &&
    !isEventPast(event) &&
    registration.method !== "none";
  return (
    <RegistrationState
      status={registrationStatus({ ...event, registration })}
      change={
        offered && registration.formStatus === "published"
          ? { formId, action: "close" }
          : offered && registration.formStatus === "closed"
            ? { formId, action: "reopen" }
            : null
      }
    />
  );
}

/** What ESSQU does not know about people who register elsewhere. */
function ElsewhereNote({ children }: { children?: ReactNode }) {
  return (
    <p className="max-w-prose text-xs text-muted-foreground">
      {children} ESSQU does not see who registers there, so they are not in this
      event&apos;s registrations, capacity, waitlist or emails.
    </p>
  );
}

function InternalSettings({
  draft,
  event,
  onChange,
  errors,
  disabled,
  access,
}: SettingsProps) {
  return (
    <>
      <div className="flex flex-col gap-3">
        <div>
          <p className="text-sm font-medium">Registration form</p>
          <p className="mt-0.5 max-w-prose text-xs text-muted-foreground">
            {event
              ? "Your questions, team registration, who can register, the waitlist and the messages are set in the event's form."
              : "It asks for a name and an email address. After you create the draft, add your own questions, team registration and messages in the event's form."}
          </p>
        </div>
        {event?.formId && access.view ? (
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link href={`/admin/forms/${event.formId}/build`}>
                Build the form
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={`/admin/forms/${event.formId}/settings`}>
                Form settings
              </Link>
            </Button>
          </div>
        ) : null}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="event-phone-required">
          Phone Number for Registration
        </Label>
        <select
          id="event-phone-required"
          name="phoneRequired"
          value={draft.phoneRequired ? "required" : "optional"}
          onChange={(input) =>
            onChange({ phoneRequired: input.target.value === "required" })
          }
          disabled={disabled}
          className="h-10 w-full rounded-md border bg-background px-3 text-sm sm:w-72"
          aria-invalid={errors.phoneRequired ? true : undefined}
          aria-describedby={
            errors.phoneRequired
              ? "event-phone-required-error"
              : "event-phone-required-hint"
          }
        >
          <option value="optional">Optional</option>
          <option value="required">Required</option>
        </select>
        {errors.phoneRequired ? (
          <FormMessage id="event-phone-required-error">
            {errors.phoneRequired}
          </FormMessage>
        ) : (
          <FormDescription id="event-phone-required-hint">
            Members&apos; numbers come from their profile. A member without one
            is asked for it.
          </FormDescription>
        )}
      </div>
      <div className="grid gap-3">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium">Limit capacity</p>
            <p className="text-xs text-muted-foreground">
              Only confirmed registrations take seats.
            </p>
          </div>
          <Switch
            checked={draft.limited}
            onCheckedChange={(limited) => onChange({ limited })}
            aria-label="Limit capacity"
            disabled={disabled}
          />
        </div>
        {draft.limited ? (
          <div className="grid gap-1.5">
            <Label htmlFor="event-capacity">Capacity</Label>
            <Input
              id="event-capacity"
              name="capacity"
              type="number"
              disabled={disabled}
              min={Math.max(1, event?.confirmedCount ?? 0)}
              step={1}
              required
              value={draft.capacity}
              onChange={(input) => onChange({ capacity: input.target.value })}
              className="h-10 w-full sm:w-40"
              aria-invalid={errors.capacity ? true : undefined}
              aria-describedby={
                [
                  errors.capacity && "event-capacity-error",
                  event?.confirmedCount && "event-capacity-hint",
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
            />
            {errors.capacity ? (
              <FormMessage id="event-capacity-error">
                {errors.capacity}
              </FormMessage>
            ) : null}
            {event && event.confirmedCount > 0 ? (
              <FormDescription id="event-capacity-hint">
                At least {event.confirmedCount}: the confirmed registrations
                keep their seats.
              </FormDescription>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}

function ExternalSettings({
  draft,
  onChange,
  errors,
  disabled,
}: SettingsProps) {
  const checked = checkRegistrationUrl(draft.url);
  const url = "url" in checked ? checked.url : null;
  const site = url ? registrationSite(url) : null;
  const advice = url ? linkAdvice(url) : null;
  return (
    <>
      <FormField
        htmlFor="event-registration-url"
        label="Registration link"
        required
        error={errors.registrationUrl}
      >
        <Input
          id="event-registration-url"
          name="registrationUrl"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          maxLength={REGISTRATION_URL_MAX}
          disabled={disabled}
          placeholder="https://forms.gle/…"
          value={draft.url}
          onChange={(input) => onChange({ url: input.target.value })}
          className="h-10"
          aria-invalid={errors.registrationUrl ? true : undefined}
          aria-describedby={
            errors.registrationUrl
              ? "event-registration-url-error"
              : "event-registration-url-hint"
          }
        />
      </FormField>
      <div
        id="event-registration-url-hint"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
      >
        {url && site ? (
          <>
            <p>
              “Register now” opens {site.name ? `${site.name} (` : ""}
              <bdi dir="ltr">{site.host}</bdi>
              {site.name ? ")" : ""} in a new tab.
            </p>
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2"
            >
              Try the link
              <ExternalLink aria-hidden="true" className="size-3.5" />
            </a>
          </>
        ) : (
          <p>
            Google Forms, Microsoft Forms or any registration page, with
            https:// or http://.
          </p>
        )}
      </div>
      {advice === "google_edit" ? (
        <Alert>
          <AlertTitle>This is the form&apos;s editing address</AlertTitle>
          <AlertDescription>
            Visitors would be asked for permission. In Google Forms, choose Send
            (or Publish), copy the link there, and paste it here.
          </AlertDescription>
        </Alert>
      ) : advice === "unencrypted" ? (
        <Alert>
          <AlertTitle>This link is not encrypted</AlertTitle>
          <AlertDescription>
            People&apos;s answers would be sent without protection. Use an
            https:// address if the site has one.
          </AlertDescription>
        </Alert>
      ) : null}
      <ElsewhereNote>
        The other site decides when its form closes; the dates here only show or
        hide the button.
      </ElsewhereNote>
    </>
  );
}

function EmailSettings({ draft, onChange, errors, disabled }: SettingsProps) {
  const checked = checkRegistrationEmail(draft.email);
  const english = draft.titleEn.trim() || draft.titleAr.trim();
  const arabic = draft.titleAr.trim() || draft.titleEn.trim();
  return (
    <>
      <FormField
        htmlFor="event-registration-email"
        label="Registration email"
        required
        error={errors.registrationEmail}
        description="Shown on the event page while registration is open. Use an address several organizers read."
      >
        <Input
          id="event-registration-email"
          name="registrationEmail"
          type="email"
          inputMode="email"
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          maxLength={REGISTRATION_EMAIL_MAX}
          disabled={disabled}
          placeholder="events@example.com"
          value={draft.email}
          onChange={(input) => onChange({ email: input.target.value })}
          className="h-10"
          aria-invalid={errors.registrationEmail ? true : undefined}
          aria-describedby={
            errors.registrationEmail
              ? "event-registration-email-error"
              : "event-registration-email-description"
          }
        />
      </FormField>
      {"email" in checked && english ? (
        <div className="grid gap-1.5 text-xs text-muted-foreground">
          <p>“Register by email” starts a message with this subject:</p>
          <ul className="grid gap-1 text-foreground">
            <li>{registrationSubject(english, "en")}</li>
            <li lang="ar" dir="rtl">
              {registrationSubject(arabic, "ar")}
            </li>
          </ul>
        </div>
      ) : null}
      <ElsewhereNote />
    </>
  );
}

function NoneSettings({ event }: SettingsProps) {
  return (
    <>
      <div className="grid gap-1.5 text-sm">
        <p className="text-xs text-muted-foreground">
          The event page shows this instead of a form or a button:
        </p>
        {(["en", "ar"] as const).map((language) => (
          <p
            key={language}
            lang={language}
            dir={language === "ar" ? "rtl" : "ltr"}
          >
            <span className="font-medium">
              {NO_REGISTRATION[language].title}.
            </span>{" "}
            {NO_REGISTRATION[language].text}
          </p>
        ))}
      </div>
      <p className="max-w-prose text-xs text-muted-foreground">
        To record who came, set the event&apos;s attendance to accept people
        without a registration
        {event ? (
          <>
            {" "}
            in{" "}
            <Link
              href={`/admin/events/${event.id}/attendance`}
              className="font-medium text-foreground underline underline-offset-2"
            >
              Attendance &amp; QR
            </Link>
          </>
        ) : null}
        .
      </p>
    </>
  );
}

type SettingsProps = {
  draft: EventDraft;
  event?: AdminEvent;
  onChange: (change: Partial<EventDraft>) => void;
  errors: EventFieldErrors;
  disabled: boolean;
  access: FormAccess;
};

const SETTINGS = {
  internal: InternalSettings,
  external: ExternalSettings,
  email: EmailSettings,
  none: NoneSettings,
} as const;

/** An optional date of the registration, sent only when it was changed. */
function DateField({
  id,
  name,
  label,
  value,
  saved,
  min,
  disabled,
  error,
  hint,
  onChange,
}: {
  id: string;
  name: string;
  label: string;
  value: string;
  saved: string;
  min?: string;
  disabled: boolean;
  error?: string;
  hint: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>
        {label}
        <span className="font-normal text-muted-foreground">Optional</span>
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          name={value === saved ? undefined : name}
          type="datetime-local"
          disabled={disabled}
          min={min || EVENT_DATE_RANGE.min}
          max={EVENT_DATE_RANGE.max}
          value={value}
          onChange={(input) => onChange(input.target.value)}
          className="h-10 w-full sm:w-64"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : `${id}-hint`}
        />
        {value && !disabled ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Clear: ${label}`}
            onClick={() => onChange("")}
          >
            Clear
          </Button>
        ) : null}
      </div>
      {error ? (
        <FormMessage id={`${id}-error`}>{error}</FormMessage>
      ) : (
        <FormDescription id={`${id}-hint`}>{hint}</FormDescription>
      )}
    </div>
  );
}

/**
 * How people register (ADR 0053): the method, its own settings, and when registration is open. Only
 * the chosen method's fields are shown; what the others hold stays saved. The dates and the manual
 * close belong to the event's form and apply to every method but none.
 */
export function RegistrationFields({
  saved,
  ...props
}: SettingsProps & { saved: EventDraft }) {
  const { draft, event, onChange, errors, disabled, access } = props;
  const { method } = draft;
  const Settings = SETTINGS[method];
  const registered = event?.registration
    ? event.registration.confirmed +
      event.registration.waitlisted +
      event.registration.pending
    : 0;
  const changed = Boolean(event) && method !== saved.method;
  return (
    <EditorSection
      title="Registration"
      description="How people register for this event, and when. Each event uses one method."
    >
      {event ? <StateRow event={event} access={access} /> : null}
      <fieldset
        className="grid gap-2"
        aria-describedby={
          errors.registrationMethod ? "event-registration-error" : undefined
        }
      >
        <legend className="mb-2 text-sm font-medium">
          How do people register?
        </legend>
        <div className="grid gap-3 @lg/main:grid-cols-2 @6xl/main:grid-cols-4">
          {REGISTRATION_METHODS.map((value) => (
            <MethodChoice
              key={value}
              method={value}
              checked={method === value}
              saved={Boolean(event) && saved.method === value}
              disabled={disabled}
              onChoose={() => onChange({ method: value })}
            />
          ))}
        </div>
        {errors.registrationMethod ? (
          <FormMessage id="event-registration-error">
            {errors.registrationMethod}
          </FormMessage>
        ) : null}
      </fieldset>
      {changed && registered > 0 ? (
        <Alert>
          <AlertTitle>{people(registered)} registered here already</AlertTitle>
          <AlertDescription>
            {method === "internal"
              ? "Their registrations are kept, and the ESSQU form takes new ones again after you save."
              : "Their registrations, answers, attendance and certificates are kept, and so is the form. It stops taking new registrations when you save, and nobody is emailed about it."}
          </AlertDescription>
        </Alert>
      ) : null}
      {/* Another method leaves the ESSQU form's own settings as they were saved. */}
      {method !== "internal" ? (
        <>
          <input
            type="hidden"
            name="phoneRequired"
            value={saved.phoneRequired ? "required" : "optional"}
          />
          {saved.limited ? (
            <input type="hidden" name="capacity" value={saved.capacity} />
          ) : null}
        </>
      ) : null}
      <div
        className={cn(
          "grid gap-x-12 gap-y-8",
          method !== "none" && "@3xl/main:grid-cols-2"
        )}
      >
        <div className="flex min-w-0 flex-col gap-5">
          <Settings {...props} />
        </div>
        {method !== "none" ? (
          <fieldset className="flex min-w-0 flex-col gap-5">
            <legend className="sr-only">When registration is open</legend>
            <DateField
              id="event-registration-opens"
              name="registrationOpensAt"
              label="Registration opens"
              value={draft.opensAt}
              saved={saved.opensAt}
              disabled={disabled || !access.edit}
              error={errors.registrationOpensAt}
              hint="Empty: as soon as the event is published. Until then visitors see the opening date."
              onChange={(opensAt) => onChange({ opensAt })}
            />
            <DateField
              id="event-registration-closes"
              name="registrationClosesAt"
              label="Registration closes"
              value={draft.closesAt}
              saved={saved.closesAt}
              min={draft.opensAt}
              disabled={disabled || !access.edit}
              error={errors.registrationClosesAt}
              hint="Empty: when the event starts. Registration never stays open after that."
              onChange={(closesAt) => onChange({ closesAt })}
            />
            {!disabled && !access.edit ? (
              <p className="text-xs text-muted-foreground">
                Changing these dates needs the Edit forms permission for this
                committee.
              </p>
            ) : null}
          </fieldset>
        ) : null}
      </div>
    </EditorSection>
  );
}
