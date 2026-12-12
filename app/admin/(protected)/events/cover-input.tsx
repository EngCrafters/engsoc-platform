"use client";

import { useEffect, useRef, useState } from "react";
import { ImageIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { prepareUpload } from "@/lib/images/prepare-upload";
import {
  IMAGE_PROFILES,
  IMAGE_TYPES,
  MAX_UPLOAD_BYTES,
  type ImageFacts,
} from "@/lib/images/profiles";

const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * The event's cover. A photo up to 10 MB can be chosen; one too large for the form is made smaller
 * in the browser first, and saving waits for it. Core's image pipeline (ADR 0044) then optimizes
 * it into a WebP of at most 1600 px with a card and a thumbnail, and keeps nothing else. The editor
 * gives it a new key after each save, so it starts again from the stored cover.
 */
export function CoverInput({
  eventId,
  coverKey,
  disabled,
  invalid,
  onChange,
}: {
  eventId?: string;
  /** The stored cover's key, or null without one. */
  coverKey: string | null;
  disabled: boolean;
  invalid?: boolean;
  /** Whether saving would change the cover. */
  onChange?: (changed: boolean) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [chosen, setChosen] = useState<ImageFacts | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview]
  );
  const src = file
    ? preview
    : !removed && coverKey && eventId
      ? // The key changes with the image, so a browser never shows the cover it had before.
        `/admin/events/${eventId}/image?size=card&v=${coverKey.split("/").pop()?.slice(0, 8)}`
      : null;

  const clear = (message = "") => {
    if (input.current) {
      input.current.value = "";
      input.current.setCustomValidity("");
    }
    setFile(null);
    setChosen(null);
    setPreview(null);
    setError(message);
    onChange?.(removed);
  };

  return (
    <div className="grid content-start gap-3">
      <Label htmlFor="event-cover">Cover image</Label>
      {src ? (
        <div className="grid gap-2">
          {/* Authenticated previews must use the browser's session cookies. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt="Event cover preview"
            className="max-h-72 w-full rounded-lg border bg-muted/30 object-contain"
          />
        </div>
      ) : (
        <div className="flex aspect-[2/1] max-h-72 w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed text-muted-foreground">
          <ImageIcon aria-hidden="true" className="size-6" />
          <p className="text-sm">No cover image</p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={input}
          id="event-cover"
          name="cover"
          type="file"
          accept={IMAGE_TYPES.join(",")}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby="event-cover-hint"
          className="h-9 min-w-0 flex-1"
          onChange={async (e) => {
            const field = e.currentTarget;
            const selected = field.files?.[0] ?? null;
            setError("");
            if (!selected) return clear();
            if (
              selected.size > MAX_UPLOAD_BYTES ||
              !(IMAGE_TYPES as readonly string[]).includes(selected.type)
            )
              return clear("Choose a JPEG, PNG or WebP image up to 10 MB.");
            // Saving waits until a large photo has been made small enough to send.
            field.setCustomValidity("The cover image is still being prepared.");
            setPreparing(true);
            const prepared = await prepareUpload(
              selected,
              "longest" in IMAGE_PROFILES.event.shape
                ? IMAGE_PROFILES.event.shape.longest
                : 1600
            );
            setPreparing(false);
            if (!prepared)
              return clear(
                "This image could not be read. Choose a JPEG, PNG or WebP photo."
              );
            if (prepared.file !== selected) {
              const transfer = new DataTransfer();
              transfer.items.add(prepared.file);
              field.files = transfer.files;
            }
            field.setCustomValidity("");
            setFile(prepared.file);
            setChosen(prepared.source);
            setPreview(URL.createObjectURL(prepared.file));
            setRemoved(false);
            onChange?.(true);
          }}
        />
        {src ? (
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={disabled}
            onClick={() => {
              clear();
              setRemoved(true);
              onChange?.(Boolean(coverKey));
            }}
          >
            Remove image
          </Button>
        ) : null}
      </div>
      <input type="hidden" name="removeCover" value={removed ? "yes" : "no"} />
      {preparing && (
        <p role="status" className="text-sm text-muted-foreground">
          Preparing the image…
        </p>
      )}
      {chosen && !preparing && (
        <p role="status" className="text-sm text-muted-foreground">
          Chosen: {chosen.width} × {chosen.height} · {size(chosen.bytes)}. Saved
          as an optimized WebP when you save the event.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <p id="event-cover-hint" className="text-xs text-muted-foreground">
        JPEG, PNG or WebP, up to 10 MB. It is optimized when you save: at most
        1600 px, with smaller copies for event lists.
      </p>
    </div>
  );
}
