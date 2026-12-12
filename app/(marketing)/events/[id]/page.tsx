import Link from "next/link";
import { notFound } from "next/navigation";
import { ExternalLink, Mail } from "lucide-react";
import { BidiText, EventDescription } from "@/components/event-description";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { getPublicEvent, type PublicEvent } from "@/lib/events";
import { shownText } from "@/lib/events/description";
import { formatEventDate } from "@/lib/events/format";
import { mailtoHref, registrationSubject } from "@/lib/events/registration";
import {
  registrationIntro,
  registrationOf,
} from "@/lib/events/registration-note";
import { RegistrationForm } from "../../registration-form";

export const dynamic = "force-dynamic";

/** What a visitor does to register, by the event's method (ADR 0053). */
function Registration({ event }: { event: PublicEvent }) {
  const { method, state, url, email } = registrationOf(event);
  if (method === "internal")
    return state === "not_open" || state === "full" ? null : (
      <RegistrationForm
        eventId={event.id}
        availability={event.availability}
        phoneRequired={event.phoneRequired}
      />
    );
  if (url)
    return (
      <Button asChild className="h-10">
        <a href={url} target="_blank" rel="noopener noreferrer">
          Register now
          <ExternalLink aria-hidden="true" data-icon="inline-end" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      </Button>
    );
  if (email)
    return (
      <div className="grid gap-4">
        <Button asChild className="h-10 w-fit">
          <a href={mailtoHref(email, registrationSubject(event.title, "en"))}>
            <Mail aria-hidden="true" data-icon="inline-start" />
            Register by email
          </a>
        </Button>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <span className="font-medium break-all select-all">{email}</span>
          <CopyButton
            text={email}
            copied="Email address copied."
            failed="Your browser didn’t allow copying."
          >
            Copy address
          </CopyButton>
        </div>
      </div>
    );
  return null;
}

export default async function PublicEventPage({
  params,
}: PageProps<"/events/[id]">) {
  const { id } = await params;
  const event = await getPublicEvent(id);
  if (!event) notFound();

  const { title, text } = registrationIntro(event);
  const description = shownText(
    { en: event.descriptionEn ?? event.description, ar: event.descriptionAr },
    "en"
  );
  return (
    <article className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
      <Link
        href="/"
        className="text-sm font-medium underline underline-offset-4 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        All events
      </Link>
      <header className="mt-7 border-b border-border pb-8">
        <p className="text-sm font-medium text-muted-foreground">
          {formatEventDate(event.eventDate, true)}
        </p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight">
          <BidiText text={event.title} />
        </h1>
        <dl className="mt-6 text-sm">
          <dt className="font-medium text-foreground">Location</dt>
          <dd className="mt-1 text-foreground/80">
            {event.location ?? "Location to be confirmed"}
          </dd>
        </dl>
      </header>
      {description ? (
        <section aria-labelledby="about-heading" className="mt-8">
          <h2 id="about-heading" className="text-xl font-semibold">
            About this event
          </h2>
          <EventDescription
            text={description.text}
            typedIn={description.language}
            className="mt-4"
          />
        </section>
      ) : null}
      <section
        aria-labelledby="registration-heading"
        className="mt-10 rounded-lg border p-5 sm:p-6"
      >
        <h2 id="registration-heading" className="text-xl font-semibold">
          {title}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">{text}</p>
        <div className="mt-5 empty:hidden">
          <Registration event={event} />
        </div>
      </section>
    </article>
  );
}
