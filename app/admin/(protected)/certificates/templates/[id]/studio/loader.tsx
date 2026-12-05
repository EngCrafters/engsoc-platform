"use client";
import dynamic from "next/dynamic";
import type { StudioTemplate, StudioVersion } from "./studio";

// Konva draws on a browser canvas: the studio loads in the browser only.
const TemplateStudio = dynamic(
  () => import("./studio").then((m) => m.TemplateStudio),
  {
    ssr: false,
    loading: () => (
      <p
        role="status"
        className="rounded-lg border p-6 text-sm text-muted-foreground"
      >
        Loading the studio…
      </p>
    ),
  }
);

export function StudioLoader(props: {
  template: StudioTemplate;
  initialDesign: unknown;
  versions: StudioVersion[];
  committees: { id: string; name: string }[];
  mediaOwners?: { value: string; label: string }[];
}) {
  return <TemplateStudio {...props} />;
}
