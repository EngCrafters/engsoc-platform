"use client";

import { useEffect, useRef, useState } from "react";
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
 * it into a WebP of at most 1600 px with a card and a thumbnail, and keeps nothing else.
 */
export function CoverInput({
  eventId,
  hasCover,
  disabled,
}: {
  eventId?: string;
  hasCover: boolean;
  disabled: boolean;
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
    : !removed && hasCover && eventId
      ? `/admin/events/${eventId}/image?size=card`
      : null;

  // A saved form is reset (React resets it after its action): show the stored cover again.
  useEffect(() => {
    const form = input.current?.form;
    if (!form) return;
    const reset = () => {
      setFile(null);
      setChosen(null);
      setPreview(null);
      setRemoved(false);
      setError("");
    };
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, []);

  const clear = (message = "") => {
    if (input.current) {
      input.current.value = "";
      input.current.setCustomValidity("");
    }
    setFile(null);
    setChosen(null);
    setPreview(null);
    setError(message);
  };

  return (
    <div className="grid gap-3">
      <Label htmlFor="event-cover">Cover image</Label>
      <Input
        ref={input}
        id="event-cover"
        name="cover"
        type="file"
        accept={IMAGE_TYPES.join(",")}
        disabled={disabled}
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
        }}
      />
      <input type="hidden" name="removeCover" value={removed ? "yes" : "no"} />
      <p className="text-xs text-muted-foreground">
        JPEG, PNG or WebP, up to 10 MB. It is optimized when you save: at most
        1600 px, with smaller copies for event lists. Upload, replace or remove
        the cover, then save the event.
      </p>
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
      {src && (
        <div className="grid gap-2">
          {/* Authenticated previews must use the browser's session cookies. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt="Event cover preview"
            className="max-h-64 w-full rounded-lg border object-contain"
          />
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => {
              clear();
              setRemoved(true);
            }}
          >
            Remove image
          </Button>
        </div>
      )}
    </div>
  );
}
