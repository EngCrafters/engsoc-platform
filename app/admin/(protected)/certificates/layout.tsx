import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { getManagerContext } from "@/lib/auth/manager";
import { canAny, type PermissionKey } from "@/lib/auth/permissions";
import { CertificateTabs } from "./tabs";

export const metadata = { referrer: "same-origin" as const };

const ANY: PermissionKey[] = [
  "certificates.view",
  "certificates.design",
  "certificates.global",
  "certificates.issue",
  "certificates.issue_linked",
  "certificates.automation",
  "certificates.settings",
];

/**
 * The Certificate Management section (ADR 0033): an independent, society-wide module. Holders of any
 * certificate permission see it; each page and every routine checks its own permission again.
 */
export default async function CertificatesLayout({
  children,
}: {
  children: ReactNode;
}) {
  const manager = await getManagerContext();
  if (manager.kind !== "manager") return null;
  if (!ANY.some((key) => canAny(manager, key))) notFound();
  const show = {
    overview: canAny(manager, "certificates.view"),
    templates:
      canAny(manager, "certificates.view") ||
      canAny(manager, "certificates.design") ||
      canAny(manager, "certificates.global"),
    issue:
      canAny(manager, "certificates.issue") ||
      canAny(manager, "certificates.issue_linked") ||
      canAny(manager, "certificates.automation"),
    issued: canAny(manager, "certificates.view"),
    settings: canAny(manager, "certificates.view"),
    history: canAny(manager, "certificates.view"),
  };
  return (
    <section className="flex flex-col gap-6">
      <CertificateTabs show={show} />
      {children}
    </section>
  );
}
