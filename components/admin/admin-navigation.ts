import {
  Award,
  Building2,
  CalendarDays,
  CalendarPlus,
  ClipboardList,
  ChartColumn,
  CircleUserRound,
  Crown,
  IdCard,
  Images,
  LayoutDashboard,
  Mail,
  Shield,
  ShieldCheck,
  UserCheck,
  FolderKanban,
  Users,
} from "lucide-react";
import {
  accessSummary,
  canAny,
  type DashboardAccess,
  type PermissionKey,
} from "@/lib/auth/permissions";

export const adminNavigation = {
  workspace: [
    { href: "/admin/events", label: "Events", icon: CalendarDays },
    { href: "/admin/events/new", label: "Create event", icon: CalendarPlus },
    // ADR 0046: registration forms and their template library.
    { href: "/admin/forms", label: "Registration forms", icon: ClipboardList },
  ],
  projects: [
    {
      href: "/admin/projects",
      label: "Projects Management",
      icon: FolderKanban,
    },
  ],
  /**
   * Shown only to membership reviewers (Society Affairs, Senior Management).
   * Each queue has its own entry, so leadership requests and their switch are
   * one click away (Membership → Leadership).
   */
  membership: [
    { href: "/admin/membership", label: "Applications", icon: UserCheck },
    {
      href: "/admin/membership/verifications",
      label: "SQU verification",
      icon: IdCard,
    },
    { href: "/admin/membership/leadership", label: "Leadership", icon: Crown },
  ],
  /** The certificate module (ADR 0033): holders of any certificate permission. */
  certificates: [
    { href: "/admin/certificates", label: "Certificates", icon: Award },
  ],
  /** Email Centre access is assigned explicitly (ADR 0035; the Template Studio's keys, ADR 0041). */
  communications: [
    { href: "/admin/communications/email", label: "Email Centre", icon: Mail },
  ],
  account: [
    { href: "/admin/account", label: "Account", icon: CircleUserRound },
  ],
  /** Each entry is shown to holders of its permission (ADR 0027). */
  administration: [
    { href: "/admin/administration", label: "Overview", icon: LayoutDashboard },
    {
      href: "/admin/administration/committees",
      label: "Committees",
      icon: Building2,
    },
    { href: "/admin/administration/members", label: "Members", icon: Users },
    { href: "/admin/access", label: "Accounts & access", icon: Shield },
    {
      href: "/admin/administration/permissions",
      label: "Permissions",
      icon: ShieldCheck,
    },
    // ADR 0039: Statistics Management — إدارة الإحصائيات.
    { href: "/admin/statistics", label: "Statistics", icon: ChartColumn },
    // ADR 0043: the shared media library and its storage limits.
    {
      href: "/admin/administration/media",
      label: "Storage & media",
      icon: Images,
    },
  ],
} as const;

const EVENT_ID = "[0-9a-f-]+";

export function isAdminNavActive(pathname: string, href: string) {
  if (
    href === "/admin/administration/committees" ||
    href === "/admin/administration/members" ||
    href === "/admin/administration/permissions" ||
    href === "/admin/communications/email" ||
    href === "/admin/certificates" ||
    href === "/admin/forms"
  )
    return pathname === href || pathname.startsWith(`${href}/`);
  if (href === "/admin/projects")
    return (
      pathname === "/admin/projects" || pathname.startsWith("/admin/projects/")
    );
  if (href === "/admin/membership") {
    return (
      pathname === "/admin/membership" ||
      new RegExp(`^/admin/membership/${EVENT_ID}$`, "i").test(pathname)
    );
  }
  if (
    href === "/admin/membership/verifications" ||
    href === "/admin/membership/leadership"
  )
    return new RegExp(`^${href}(/${EVENT_ID})?$`, "i").test(pathname);
  if (href === "/admin/events") {
    return (
      pathname === "/admin/events" ||
      new RegExp(`^/admin/events/${EVENT_ID}(?:/registrations)?$`, "i").test(
        pathname
      )
    );
  }
  return pathname === href;
}

export type AdminBreadcrumb = { label: string; href?: string };

/** Location trail for the header breadcrumb. The last item is the current page. */
export function adminBreadcrumbs(pathname: string): AdminBreadcrumb[] {
  if (pathname === "/admin/projects") return [{ label: "Projects Management" }];
  if (pathname.startsWith("/admin/projects/"))
    return [
      { label: "Projects Management", href: "/admin/projects" },
      { label: "Project" },
    ];
  if (pathname === "/admin/access")
    return [
      { label: "Administration", href: "/admin/administration" },
      { label: "Accounts & access" },
    ];
  if (pathname === "/admin/administration")
    return [{ label: "Administration" }];
  if (pathname === "/admin/administration/permissions")
    return [
      { label: "Administration", href: "/admin/administration" },
      { label: "Permissions" },
    ];
  if (pathname.startsWith("/admin/administration/permissions/"))
    return [
      { label: "Administration", href: "/admin/administration" },
      { label: "Permissions", href: "/admin/administration/permissions" },
      { label: "Group" },
    ];
  if (pathname === "/admin/communications/email")
    return [{ label: "Communications" }, { label: "Email Centre" }];
  if (pathname.startsWith("/admin/communications/email/"))
    return [
      { label: "Communications" },
      { label: "Email Centre", href: "/admin/communications/email" },
      { label: "Message" },
    ];
  if (pathname === "/admin/administration/media")
    return [
      { label: "Administration", href: "/admin/administration" },
      { label: "Storage & media" },
    ];
  for (const [section, label, item] of [
    ["committees", "Committees", "Committee"],
    ["members", "Members", "Member"],
  ] as const) {
    const base = `/admin/administration/${section}`;
    if (pathname === base)
      return [
        { label: "Administration", href: "/admin/administration" },
        { label },
      ];
    if (pathname.startsWith(`${base}/`))
      return [
        { label: "Administration", href: "/admin/administration" },
        { label, href: base },
        { label: item },
      ];
  }
  if (pathname === "/admin/membership")
    return [{ label: "Membership applications" }];
  for (const [section, label] of [
    ["verifications", "SQU verification"],
    ["leadership", "Leadership"],
  ] as const) {
    const base = `/admin/membership/${section}`;
    if (pathname === base)
      return [{ label: "Membership", href: "/admin/membership" }, { label }];
    if (new RegExp(`^${base}/${EVENT_ID}$`, "i").test(pathname))
      return [
        { label: "Membership", href: "/admin/membership" },
        { label, href: base },
        { label: "Request" },
      ];
  }
  if (new RegExp(`^/admin/membership/${EVENT_ID}$`, "i").test(pathname)) {
    return [
      { label: "Membership applications", href: "/admin/membership" },
      { label: "Application" },
    ];
  }
  if (pathname === "/admin/certificates") return [{ label: "Certificates" }];
  if (pathname.startsWith("/admin/certificates/")) {
    const section = pathname.split("/")[3];
    const label = (
      {
        templates: "Template Studio",
        issue: "Issue certificates",
        issued: "Issued certificates",
        settings: "Settings",
        history: "History",
      } as Record<string, string>
    )[section];
    const trail: AdminBreadcrumb[] = [
      { label: "Certificates", href: "/admin/certificates" },
    ];
    if (label)
      trail.push(
        pathname.split("/").length > 4
          ? { label, href: `/admin/certificates/${section}` }
          : { label }
      );
    if (pathname.split("/").length > 4)
      trail.push({
        label: section === "templates" ? "Template" : "Certificate",
      });
    return trail;
  }
  if (pathname === "/admin/forms") return [{ label: "Registration forms" }];
  if (pathname === "/admin/forms/templates")
    return [
      { label: "Registration forms", href: "/admin/forms" },
      { label: "Templates" },
    ];
  if (pathname.startsWith("/admin/forms/templates/"))
    return [
      { label: "Registration forms", href: "/admin/forms" },
      { label: "Templates", href: "/admin/forms/templates" },
      { label: "Template" },
    ];
  const formPath = pathname.match(
    new RegExp(
      `^/admin/forms/(${EVENT_ID})(?:/(build|responses|attendance|communications|certificates|settings))?(/${EVENT_ID})?$`,
      "i"
    )
  );
  if (formPath) {
    const trail: AdminBreadcrumb[] = [
      { label: "Registration forms", href: "/admin/forms" },
    ];
    const section = {
      build: "Build form",
      responses: "Responses",
      attendance: "Attendance",
      communications: "Communications",
      certificates: "Certificates",
      settings: "Settings",
    }[formPath[2] ?? ""];
    trail.push(
      section
        ? { label: "Form", href: `/admin/forms/${formPath[1]}` }
        : { label: "Form" }
    );
    if (section)
      trail.push(
        formPath[3]
          ? {
              label: section,
              href: `/admin/forms/${formPath[1]}/${formPath[2]}`,
            }
          : { label: section }
      );
    if (formPath[3]) trail.push({ label: "Response" });
    return trail;
  }
  if (pathname === "/admin/account") return [{ label: "Account" }];
  if (pathname === "/admin/statistics")
    return [{ label: "Statistics Management" }];
  if (pathname === "/admin/events/new") {
    return [{ label: "Events", href: "/admin/events" }, { label: "New event" }];
  }
  const registrations = pathname.match(
    new RegExp(`^/admin/events/(${EVENT_ID})/registrations$`, "i")
  );
  if (registrations) {
    return [
      { label: "Events", href: "/admin/events" },
      { label: "Event", href: `/admin/events/${registrations[1]}` },
      { label: "Registrations" },
    ];
  }
  if (new RegExp(`^/admin/events/${EVENT_ID}$`, "i").test(pathname)) {
    return [{ label: "Events", href: "/admin/events" }, { label: "Event" }];
  }
  return [{ label: "Events" }];
}

/**
 * Which navigation entries to show, from the person's permissions (ADR 0027). Computed on the
 * server and passed to the sidebar as plain data; it only hides entries, and every page and routine
 * checks its permission again.
 */
export type DashboardNav = {
  roleLabel: string;
  /** "All Committees", one committee's name, or how many committees the events cover. */
  scopeLabel: string | null;
  items: Record<string, boolean>;
};

const NAV_PERMISSION: Record<string, PermissionKey[]> = {
  "/admin/events": ["events.view"],
  "/admin/events/new": ["events.create"],
  "/admin/forms": ["forms.view", "forms.create", "forms.templates"],
  "/admin/projects": ["projects.view"],
  "/admin/membership": ["membership.view"],
  "/admin/membership/verifications": ["squ.view", "settings.verification"],
  "/admin/membership/leadership": ["leadership.view", "settings.verification"],
  "/admin/communications/email": [
    "email.view",
    "email.compose",
    "email.send",
    "email.manage",
    "email.templates",
    "email.templates_publish",
    "email.history",
  ],
  "/admin/certificates": [
    "certificates.view",
    "certificates.design",
    "certificates.global",
    "certificates.issue",
    "certificates.issue_linked",
    "certificates.automation",
    "certificates.settings",
  ],
  "/admin/account": [],
  "/admin/administration": ["committees.view"],
  "/admin/administration/committees": [
    "committees.view",
    "teams.manage",
    "leadership.assign",
  ],
  "/admin/administration/members": ["members.view"],
  "/admin/access": ["accounts.view"],
  "/admin/administration/permissions": ["permissions.manage"],
  "/admin/statistics": ["statistics.view", "statistics.manage"],
  "/admin/administration/media": [
    "media.view",
    "media.upload",
    "media.edit",
    "media.delete",
    "media.settings",
  ],
};

export function dashboardNav(manager: {
  access: DashboardAccess;
  committees: ReadonlyArray<{ name: string }>;
}): DashboardNav {
  const items: Record<string, boolean> = {};
  for (const [href, keys] of Object.entries(NAV_PERMISSION))
    items[href] = keys.length === 0 || keys.some((key) => canAny(manager, key));
  const scope = manager.access.permissions["events.view"];
  return {
    roleLabel: accessSummary(manager.access),
    scopeLabel: !scope
      ? null
      : scope === "all"
        ? "All Committees"
        : manager.committees.length === 1
          ? manager.committees[0].name
          : `${manager.committees.length} committees`,
    items,
  };
}
