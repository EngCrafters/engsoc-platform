"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  ["overview", "/admin/certificates", "Overview"],
  ["templates", "/admin/certificates/templates", "Template Studio"],
  ["issue", "/admin/certificates/issue", "Issue certificates"],
  ["issued", "/admin/certificates/issued", "Issued certificates"],
  ["settings", "/admin/certificates/settings", "Settings"],
  ["history", "/admin/certificates/history", "History"],
] as const;

export function CertificateTabs({
  show,
}: {
  show: Record<(typeof TABS)[number][0], boolean>;
}) {
  const pathname = usePathname();
  const active = (href: string) =>
    href === "/admin/certificates"
      ? pathname === href
      : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav aria-label="Certificates" className="-mx-1 overflow-x-auto border-b">
      <ul className="flex min-w-max gap-1 px-1">
        {TABS.filter(([id]) => show[id]).map(([id, href, label]) => (
          <li key={id}>
            <Link
              href={href}
              aria-current={active(href) ? "page" : undefined}
              className={`inline-flex h-10 items-center border-b-2 px-3 text-sm font-medium ${active(href) ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
