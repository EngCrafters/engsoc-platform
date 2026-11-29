"use client";

import { useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ChevronsUpDown,
  CircleUserRound,
  Layers3,
  LogOut,
  Monitor,
  Moon,
  Settings2,
  Sun,
} from "lucide-react";
import { useTheme } from "next-themes";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { BrandMark } from "@/components/ui/brand-mark";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  adminNavigation,
  isAdminNavActive,
  type DashboardNav,
} from "@/components/admin/admin-navigation";

type OpenSettings = (trigger: HTMLElement) => void;
export type MembershipNavigation =
  | {
      /** Applications pending or verified. */
      awaiting: number;
      squPending: number;
      leadershipPending: number;
    }
  | { unavailable: "setup-required" | "database-error" };

/** Items waiting in each membership queue, for that queue's sidebar entry. */
function membershipCount(
  membership: Extract<MembershipNavigation, { awaiting: number }>,
  href: string
) {
  return href === "/admin/membership/verifications"
    ? membership.squPending
    : href === "/admin/membership/leadership"
      ? membership.leadershipPending
      : membership.awaiting;
}

function NavLink({
  href,
  label,
  icon: Icon,
  badge,
  badgeLabel,
}: {
  href: string;
  label: string;
  icon: (typeof adminNavigation.workspace)[number]["icon"];
  badge?: number | string;
  badgeLabel?: string;
}) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const active = isAdminNavActive(pathname, href);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={label}>
        <Link
          href={href}
          aria-current={active ? "page" : undefined}
          onClick={() => setOpenMobile(false)}
        >
          <Icon aria-hidden="true" />
          <span>{label}</span>
          {badge ? (
            <span className="sr-only">, {badgeLabel ?? badge}</span>
          ) : null}
        </Link>
      </SidebarMenuButton>
      {badge ? (
        <SidebarMenuBadge aria-hidden="true" className="tabular-nums">
          {badge}
        </SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  );
}

function SettingsButton({ onOpenSettings }: { onOpenSettings: OpenSettings }) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        tooltip="Settings"
        aria-haspopup="dialog"
        onClick={(event) => {
          const trigger = event.currentTarget;
          setOpenMobile(false);
          onOpenSettings(trigger);
        }}
      >
        <Settings2 aria-hidden="true" />
        <span>Settings</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function AccountMenu({
  email,
  roleLabel,
  logoutAction,
  onOpenSettings,
}: {
  email: string | null;
  roleLabel: string;
  logoutAction: () => void | Promise<void>;
  onOpenSettings: OpenSettings;
}) {
  const { isMobile, setOpenMobile } = useSidebar();
  const { theme, setTheme } = useTheme();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const logoutForm = useRef<HTMLFormElement>(null);
  const identity = email ?? "Signed in";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              ref={triggerRef}
              size="lg"
              aria-label="Account menu"
              className="data-[state=open]:bg-sidebar-accent"
            >
              <Avatar className="size-8 rounded-lg">
                <AvatarFallback className="rounded-lg">
                  {identity.charAt(0).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium" title={identity}>
                  {identity}
                </span>
                <span
                  className="truncate text-xs text-muted-foreground"
                  title={roleLabel}
                >
                  {roleLabel}
                </span>
              </div>
              <ChevronsUpDown
                aria-hidden="true"
                className="ml-auto size-4 text-muted-foreground"
              />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="min-w-56 rounded-lg"
            side={isMobile ? "top" : "right"}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuLabel className="font-normal">
              <span className="block truncate text-sm font-medium">
                {identity}
              </span>
              <span className="block text-xs text-muted-foreground">
                {roleLabel}
              </span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem asChild>
                <Link
                  href="/admin/account"
                  onClick={() => setOpenMobile(false)}
                >
                  <CircleUserRound aria-hidden="true" />
                  Account
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  setOpenMobile(false);
                  if (triggerRef.current) onOpenSettings(triggerRef.current);
                }}
              >
                <Settings2 aria-hidden="true" />
                Settings
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              Theme
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={theme ?? "system"}
              onValueChange={setTheme}
            >
              <DropdownMenuRadioItem value="light">
                <Sun aria-hidden="true" />
                Light
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="dark">
                <Moon aria-hidden="true" />
                Dark
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="system">
                <Monitor aria-hidden="true" />
                System
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => logoutForm.current?.requestSubmit()}
            >
              <LogOut aria-hidden="true" />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <form ref={logoutForm} action={logoutAction} className="hidden" />
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function AdminSidebar({
  email,
  nav,
  membership = null,
  logoutAction,
  onOpenSettings,
  ...props
}: {
  email: string | null;
  /** Which entries the person's permissions open (ADR 0027), computed on the server. */
  nav: DashboardNav;
  /**
   * Present only for membership reviewers; `awaiting` = pending + verified.
   * `unavailable`: the database could not confirm access, so the section
   * opens an explanation only (shown to the roles the membership rules name).
   */
  membership?: MembershipNavigation | null;
  logoutAction: () => void | Promise<void>;
  onOpenSettings: OpenSettings;
} & Omit<React.ComponentProps<typeof Sidebar>, "children">) {
  const show = (link: { href: string }) => nav.items[link.href] === true;

  return (
    <Sidebar collapsible="offcanvas" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild size="lg">
              <Link href="/admin/events">
                <BrandMark size={32} />
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-semibold">
                    Engineering Society
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    Administration
                  </span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Administration</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu aria-label="Administration">
              {adminNavigation.workspace.filter(show).map((link) => (
                <NavLink key={link.href} {...link} />
              ))}
              {adminNavigation.projects.filter(show).map((link) => (
                <NavLink key={link.href} {...link} />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {membership ? (
          <SidebarGroup>
            <SidebarGroupLabel>Membership</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu aria-label="Membership">
                {adminNavigation.membership
                  .filter(show)
                  .map((link) =>
                    "unavailable" in membership ? (
                      <NavLink
                        key={link.href}
                        {...link}
                        badge={
                          membership.unavailable === "setup-required"
                            ? "Setup"
                            : "!"
                        }
                        badgeLabel={
                          membership.unavailable === "setup-required"
                            ? "setup required"
                            : "temporarily unavailable"
                        }
                      />
                    ) : (
                      <NavLink
                        key={link.href}
                        {...link}
                        badge={membershipCount(membership, link.href)}
                        badgeLabel={`${membershipCount(membership, link.href)} awaiting a decision`}
                      />
                    )
                  )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
        {adminNavigation.certificates.some(show) ? (
          <SidebarGroup>
            <SidebarGroupLabel>Certificates</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu aria-label="Certificates">
                {adminNavigation.certificates.filter(show).map((link) => (
                  <NavLink key={link.href} {...link} />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
        {adminNavigation.communications.some(show) ? (
          <SidebarGroup>
            <SidebarGroupLabel>Communications</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu aria-label="Communications">
                {adminNavigation.communications.filter(show).map((link) => (
                  <NavLink key={link.href} {...link} />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
        {adminNavigation.administration.some(show) ? (
          <SidebarGroup>
            <SidebarGroupLabel>Society administration</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu aria-label="Society administration">
                {adminNavigation.administration.filter(show).map((link) => (
                  <NavLink key={link.href} {...link} />
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
        <SidebarGroup>
          <SidebarGroupLabel>Account</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu aria-label="Account">
              {adminNavigation.account.map((link) => (
                <NavLink key={link.href} {...link} />
              ))}
              <SettingsButton onOpenSettings={onOpenSettings} />
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        {nav.scopeLabel ? (
          <p
            role="note"
            aria-label={`Committee scope: ${nav.scopeLabel}`}
            title={nav.scopeLabel}
            className="flex items-center gap-2 px-2 text-xs text-muted-foreground"
          >
            <Layers3 aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 truncate">{nav.scopeLabel}</span>
          </p>
        ) : null}
        <AccountMenu
          email={email}
          roleLabel={nav.roleLabel}
          logoutAction={logoutAction}
          onOpenSettings={onOpenSettings}
        />
      </SidebarFooter>
    </Sidebar>
  );
}
