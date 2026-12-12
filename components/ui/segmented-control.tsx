"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A short row of choices where exactly one is on: a language, a view, a screen size. */
export function SegmentedControl<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
}: {
  /** What is being chosen, for assistive technology. */
  label: string;
  value: T;
  onChange: (next: T) => void;
  options: readonly { value: T; content: ReactNode; className?: string }[];
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("flex w-fit rounded-md border p-0.5", className)}
    >
      {options.map((option) => (
        <Button
          key={option.value}
          type="button"
          size="sm"
          role="radio"
          aria-checked={value === option.value}
          variant={value === option.value ? "secondary" : "ghost"}
          className={option.className}
          onClick={() => onChange(option.value)}
        >
          {option.content}
        </Button>
      ))}
    </div>
  );
}
