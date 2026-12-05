"use client";

import type { ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * Details, Communications (when the viewer may see them, ADR 0042) and Lifecycle for one event.
 * The panels stay mounted (the inactive ones are only hidden) so unsaved form edits survive a tab
 * switch.
 */
export function EventDetailTabs({
  details,
  lifecycle,
  communications,
}: {
  details: ReactNode;
  lifecycle: ReactNode;
  communications?: ReactNode;
}) {
  return (
    <Tabs defaultValue="details" className="gap-6">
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
