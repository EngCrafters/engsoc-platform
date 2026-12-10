"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** The form workspace's sections (ADR 0046): one route each, so every view has its own address. */
export function FormTabs({
  tabs,
}: {
  tabs: { href: string; label: string; external?: boolean }[];
}) {
  const pathname = usePathname();
  return (
    <nav aria-label="Form sections" className="border-b">
      <ul className="-mb-px flex flex-wrap gap-1">
        {tabs.map((t) => {
          const exact = !t.href.split("/").slice(4).length;
          const active = t.external
            ? false
            : exact
              ? pathname === t.href
              : pathname === t.href || pathname.startsWith(`${t.href}/`);
          return (
            <li key={t.href}>
              <Link
                href={t.href}
                aria-current={active ? "page" : undefined}
                className={`inline-flex h-9 items-center border-b-2 px-3 text-sm ${
                  active
                    ? "border-primary font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
