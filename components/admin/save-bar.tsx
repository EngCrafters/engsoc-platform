"use client";

import {
  useEffect,
  useEffectEvent,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/**
 * The bar that stays in view while a long form scrolls: what is being edited, whether it is saved,
 * and the button that submits the form. Put it first inside the form, or give it the form's id.
 */
export function SaveBar({
  label,
  status,
  dirty,
  saving,
  disabled = false,
  note,
  action = "Save changes",
  form,
}: {
  label: string;
  /** Replaces the saved or unsaved state, such as "Not saved yet". */
  status?: string;
  dirty: boolean;
  saving: boolean;
  disabled?: boolean;
  /** Shown after the state where there is room, such as the revision. */
  note?: ReactNode;
  action?: string;
  /** The id of the form to submit, when the bar is outside it. */
  form?: string;
}) {
  return (
    <div className="sticky top-0 z-20 -mx-4 -mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b bg-background/95 px-4 py-3 backdrop-blur-sm lg:-mx-6 lg:px-6">
      <p className="min-w-0 text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{label}</span>
        <span aria-hidden="true"> · </span>
        <span aria-live="polite">
          {saving
            ? "Saving…"
            : (status ?? (dirty ? "Unsaved changes" : "All changes saved"))}
        </span>
        {note ? (
          <span className="hidden tabular-nums sm:inline">
            <span aria-hidden="true"> · </span>
            {note}
          </span>
        ) : null}
      </p>
      <Button type="submit" form={form} size="lg" disabled={saving || disabled}>
        {saving ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <Save aria-hidden="true" data-icon="inline-start" />
        )}
        {saving ? "Saving…" : action}
      </Button>
    </div>
  );
}

/** Ctrl+S (⌘S) submits the form while it is on screen, rather than saving the web page. */
export function useSaveShortcut(
  form: RefObject<HTMLFormElement | null>,
  { off, busy }: { off: boolean; busy: boolean }
) {
  const onKey = useEffectEvent((key: KeyboardEvent) => {
    if (!(key.ctrlKey || key.metaKey) || key.key.toLowerCase() !== "s") return;
    if (off || !form.current?.checkVisibility()) return;
    key.preventDefault();
    if (!busy) form.current.requestSubmit();
  });
  useEffect(() => {
    const listen = (key: KeyboardEvent) => onKey(key);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
}

/**
 * Asks before unsaved changes are lost: when the tab closes or reloads, and when a link would open
 * another page of the dashboard. Returns a function that lets the next departure pass unasked.
 */
export function useUnsavedWarning(dirty: boolean) {
  const allowed = useRef(false);
  useEffect(() => {
    if (!dirty) return;
    const leave = (event: BeforeUnloadEvent) => {
      if (!allowed.current) event.preventDefault();
    };
    const follow = (event: MouseEvent) => {
      const link =
        event.target instanceof Element ? event.target.closest("a") : null;
      if (
        !link?.href ||
        link.origin !== window.location.origin ||
        (link.target && link.target !== "_self") ||
        link.hasAttribute("download") ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        link.href.split("#")[0] === window.location.href.split("#")[0]
      )
        return;
      if (window.confirm("Leave without saving? Your changes will be lost.")) {
        allowed.current = true;
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", leave);
    document.addEventListener("click", follow, true);
    return () => {
      window.removeEventListener("beforeunload", leave);
      document.removeEventListener("click", follow, true);
    };
  }, [dirty]);
  return () => {
    allowed.current = true;
  };
}
