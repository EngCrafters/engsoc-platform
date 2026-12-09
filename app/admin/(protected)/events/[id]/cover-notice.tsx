"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  describeOptimization,
  type OptimizationReport,
} from "@/lib/images/profiles";

/**
 * A new event's cover, as the image pipeline stored it (ADR 0044). Creating an event ends in a
 * redirect here, which carries the report once; it is shown, then removed from the address.
 */
export function CoverNotice({ report }: { report: OptimizationReport }) {
  const router = useRouter();
  const path = usePathname();
  useEffect(() => {
    toast.success("Event created · cover image optimized", {
      description: describeOptimization(report),
      id: "event-cover-optimized",
    });
    router.replace(path, { scroll: false });
  }, [report, router, path]);
  return null;
}
