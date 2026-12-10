"use client";

import type { ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * Details, Communications (when the viewer may see them, ADR 0042) and Lifecycle for one event.
 * The panels stay mounted (the inactive ones are only hidden) so unsaved form edits survive a tab
 * switch. `initial` opens Communications from a link (the event's registration form, ADR 0047).
 */
export function EventDetailTabs({
  details,
  lifecycle,
  communications,
  initial,
}: {
  details: ReactNode;
  lifecycle: ReactNode;
  communications?: ReactNode;
  initial?: "communications";
}) {
  return (
    <Tabs
      defaultValue={initial && communications ? initial : "details"}
      className="gap-6"
    >
      <TabsList variant="line">
        <TabsTrigger value="details">Details</TabsTrigger>
        {communications ? (
          <TabsTrigger value="communications">Communications</TabsTrigger>
        ) : null}
        <TabsTrigger value="lifecycle">Lifecycle</TabsTrigger>
      </TabsList>
      <TabsContent
        value="details"
        forceMount
        className="data-[state=inactive]:hidden"
      >
        {details}
      </TabsContent>
      {communications ? (
        <TabsContent
          value="communications"
          forceMount
          className="data-[state=inactive]:hidden"
        >
          {communications}
        </TabsContent>
      ) : null}
      <TabsContent
        value="lifecycle"
        forceMount
        className="data-[state=inactive]:hidden"
      >
        {lifecycle}
      </TabsContent>
    </Tabs>
  );
}
