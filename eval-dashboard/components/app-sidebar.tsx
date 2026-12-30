"use client";

import {
  ChevronRightIcon,
  DatabaseIcon,
  HistoryIcon,
  PencilIcon,
  ScaleIcon,
  TextAlignStartIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useState } from "react";

import { SageIcon } from "@/components/sage-icon";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import type { SweepLink } from "@/lib/reports/sweep-view.ts";
import { sidebarCookieMaxAge, sweepsMenuCookie } from "@/lib/sidebar-cookie.ts";

export interface AppSidebarProps {
  /** Whether the Sweeps menu starts open, from its cookie. */
  defaultSweepsOpen: boolean;
  /** Replies graded and replies in the newest sample. Leave it out to show no count. */
  gradeProgress?: { done: number; total: number };
  /** Show the Grade by hand link. It saves only under `make eval-dashboard-dev`. */
  showGrading?: boolean;
  /** The sweeps to list, newest first. */
  sweeps: readonly SweepLink[];
  /** How many replies are marked for training. Leave it out to show no count. */
  trainingCount?: number;
}

function isUnder(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

// A cookie rather than `localStorage`, so the layout can render the menu as you left it.
function saveCookie(name: string, value: string) {
  // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not in every browser
  document.cookie = `${name}=${value}; path=/; max-age=${sidebarCookieMaxAge}; samesite=lax`;
}

/** The Sweeps menu. It opens and closes, and lists the newest sweeps above a link to all of them. */
function SweepsMenu({
  onOpenChange,
  open,
  pathname,
  sweeps,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  pathname: string;
  sweeps: readonly SweepLink[];
}) {
  const onOverview = pathname === "/";
  return (
    <Collapsible
      onOpenChange={onOpenChange}
      open={open}
      render={<SidebarMenuItem />}
    >
      <CollapsibleTrigger render={<SidebarMenuButton />}>
        <TextAlignStartIcon aria-hidden="true" />
        <span>Sweeps</span>
        <ChevronRightIcon
          aria-hidden="true"
          className="ml-auto transition-transform group-data-panel-open/menu-button:rotate-90"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        {/* The rows run from just after the line, under the Sweeps icon, to the menu's right edge. */}
        <SidebarMenuSub className="mr-0 ml-[15px] translate-x-0 pr-0 pl-2">
          {sweeps.map((sweep) => {
            const active = isUnder(pathname, sweep.href);
            return (
              <SidebarMenuSubItem key={sweep.id}>
                <SidebarMenuSubButton
                  aria-current={active ? "page" : undefined}
                  className="translate-x-0 px-3"
                  isActive={active}
                  render={<Link href={sweep.href} title={sweep.label} />}
                >
                  <span className="min-w-0 truncate">{sweep.model}</span>
                  {sweep.day === undefined ? null : (
                    <span className="text-muted-foreground ml-auto flex-none">
                      {sweep.day}
                    </span>
                  )}
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            );
          })}
          <SidebarMenuSubItem>
            <SidebarMenuSubButton
              aria-current={onOverview ? "page" : undefined}
              className="text-muted-foreground translate-x-0 px-3"
              render={<Link href="/" />}
            >
              <span>View all</span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        </SidebarMenuSub>
      </CollapsibleContent>
    </Collapsible>
  );
}

function NavItem({
  active,
  count,
  href,
  icon,
  label,
}: {
  active: boolean;
  count?: string;
  href: string;
  icon: ReactNode;
  label: string;
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        aria-current={active ? "page" : undefined}
        isActive={active}
        render={<Link href={href} />}
      >
        {icon}
        <span>{label}</span>
      </SidebarMenuButton>
      {count === undefined ? null : (
        <SidebarMenuBadge className="top-2! text-sm">{count}</SidebarMenuBadge>
      )}
    </SidebarMenuItem>
  );
}

/** shadcn's app sidebar: Sage's leaf and name, the pages, the newest sweeps, and the older runs at the bottom. The toggle hides it completely. */
export function AppSidebar({
  defaultSweepsOpen,
  gradeProgress,
  showGrading = false,
  sweeps,
  trainingCount,
}: AppSidebarProps) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  // Kept here, because the phone drawer drops its content when it closes.
  const [sweepsOpen, setSweepsOpen] = useState(defaultSweepsOpen);
  const handleSweepsOpen = useCallback((open: boolean) => {
    setSweepsOpen(open);
    saveCookie(sweepsMenuCookie, String(open));
  }, []);

  // Close the phone drawer after a link takes you somewhere.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pathname is the trigger
  useEffect(() => {
    setOpenMobile(false);
  }, [pathname, setOpenMobile]);

  return (
    <Sidebar collapsible="offcanvas">
      <SidebarHeader className="h-14 justify-center px-2 py-0">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton className="py-1" render={<Link href="/" />}>
              <SageIcon />
              <span className="font-[500]">Sage Eval Dashboard</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu aria-label="Main">
              <SweepsMenu
                onOpenChange={handleSweepsOpen}
                open={sweepsOpen}
                pathname={pathname}
                sweeps={sweeps}
              />
              <NavItem
                active={isUnder(pathname, "/training")}
                count={
                  trainingCount === undefined
                    ? undefined
                    : String(trainingCount)
                }
                href="/training"
                icon={<DatabaseIcon aria-hidden="true" />}
                label="Training data"
              />
              <NavItem
                active={isUnder(pathname, "/judge")}
                href="/judge"
                icon={<ScaleIcon aria-hidden="true" />}
                label="Judge trust"
              />
              {showGrading ? (
                <NavItem
                  active={isUnder(pathname, "/calibration")}
                  count={
                    gradeProgress === undefined
                      ? undefined
                      : `${gradeProgress.done}/${gradeProgress.total}`
                  }
                  href="/calibration"
                  icon={<PencilIcon aria-hidden="true" />}
                  label="Grade by hand"
                />
              ) : null}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu aria-label="More">
          <NavItem
            active={isUnder(pathname, "/runs")}
            href="/runs"
            icon={<HistoryIcon aria-hidden="true" />}
            label="Older runs"
          />
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
