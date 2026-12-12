"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Copies a text and says so next to the button for a moment. */
export function CopyButton({
  text,
  copied,
  failed,
  children,
}: {
  /** The text, or what makes it when the button is pressed. */
  text: string | (() => string);
  copied: string;
  failed: string;
  children: ReactNode;
}) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 4000);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          navigator.clipboard
            .writeText(typeof text === "function" ? text() : text)
            .then(
              () => setResult("copied"),
              () => setResult("failed")
            )
        }
      >
        {result === "copied" ? (
          <Check aria-hidden="true" data-icon="inline-start" />
        ) : (
          <Copy aria-hidden="true" data-icon="inline-start" />
        )}
        {children}
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {result === "copied" ? copied : result === "failed" ? failed : ""}
      </span>
    </div>
  );
}
