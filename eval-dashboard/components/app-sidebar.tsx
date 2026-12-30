"use client";

import {
  DatabaseIcon,
  PencilIcon,
  ScaleIcon,
  TextAlignStartIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect } from "react";

import { SageIcon } from "@/components/sage-icon";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import type { RecentSweep } from "@/lib/reports/sweep-view.ts";

export interface AppSidebarProps {
  /** Replies graded and replies in the newest sample. Leave it out to show no count. */
  gradeProgress?: { done: number; total: number };
  recentSweeps: readonly RecentSweep[];
  /** Show the Grade by hand link. It saves only under `make eval-dashboard-dev`. */
  showGrading?: boolean;
  /** How many replies are marked for training. Leave it out to show no count. */
  trainingCount?: number;
}

function isUnder(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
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
        <SidebarMenuBadge>{count}</SidebarMenuBadge>
      )}
    </SidebarMenuItem>
  );
}

/** shadcn's app sidebar: Sage's leaf and name, the pages, and the newest sweeps. The toggle hides it completely. */
export function AppSidebar({
  gradeProgress,
  recentSweeps,
  showGrading = false,
  trainingCount,
}: AppSidebarProps) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();

  // Close the phone drawer after a link takes you somewhere.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pathname is the trigger
  useEffect(() => {
    setOpenMobile(false);
  }, [pathname, setOpenMobile]);

  const onSweepsPage =
    pathname === "/" ||
    isUnder(pathname, "/sweeps") ||
    isUnder(pathname, "/runs");
  return (
    <Sidebar collapsible="offcanvas">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton render={<Link href="/" />} size="lg">
              <span className="flex size-8 flex-none items-center justify-center">
                <SageIcon className="size-6!" />
              </span>
              <span className="truncate text-lg font-semibold">Sage evals</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu aria-label="Main">
              <NavItem
                active={onSweepsPage}
                href="/"
                icon={<TextAlignStartIcon aria-hidden="true" />}
                label="Sweeps"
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
        {recentSweeps.length > 0 ? (
          <SidebarGroup>
            <SidebarGroupLabel>Recent sweeps</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {recentSweeps.map((sweep) => {
                  const active = isUnder(pathname, sweep.href);
                  return (
                    <SidebarMenuItem key={sweep.id}>
                      <SidebarMenuButton
                        aria-current={active ? "page" : undefined}
                        isActive={active}
                        render={<Link href={sweep.href} />}
                        size={sweep.model.length > 0 ? "lg" : "default"}
                      >
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate">{sweep.label}</span>
                          {sweep.model.length > 0 ? (
                            <span className="text-muted-foreground truncate text-xs font-normal">
                              {sweep.model}
                            </span>
                          ) : null}
                        </span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  );
}
