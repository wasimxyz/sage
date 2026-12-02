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

import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import type { RecentSweep } from "@/lib/reports/sweep-view.ts";
import { cn } from "@/lib/utils";

export interface AppSidebarProps {
  /** Replies graded and replies in the newest sample. Leave it out to show no count. */
  gradeProgress?: { done: number; total: number };
  recentSweeps: readonly RecentSweep[];
  /** Show the Grade by hand link. It saves only under `make eval-dashboard-dev`. */
  showGrading?: boolean;
  /** How many replies are marked for training. Leave it out to show no count. */
  trainingCount?: number;
}

/** The leaf mark next to the name. */
export function LeafLogo({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={cn("text-leaf", className)}
      fill="none"
      height="24"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
      width="24"
    >
      <path d="M4.5 19.5c0-8.3 6.2-15 15-15 0 8.3-6.2 15-15 15z" />
      <path d="M4.5 19.5 13 11" />
    </svg>
  );
}

function isUnder(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

const navButtonClass =
  "h-9 gap-2.5 rounded-lg px-2.5 text-sm font-normal text-sidebar-foreground hover:bg-sidebar-accent/70 data-active:font-semibold";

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
        className={navButtonClass}
        isActive={active}
        render={<Link href={href} />}
      >
        {icon}
        <span>{label}</span>
        {count === undefined ? null : (
          <span className="text-muted-foreground ml-auto text-xs font-normal tabular-nums">
            {count}
          </span>
        )}
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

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
      <SidebarHeader className="px-3.5 pt-5">
        <Link
          className="flex items-center gap-2.5 rounded-lg px-2.5 py-1"
          href="/"
        >
          <LeafLogo />
          <span className="text-base font-bold tracking-[-0.01em]">
            Sage evals
          </span>
        </Link>
      </SidebarHeader>
      <SidebarContent className="gap-5 px-3.5 pt-4">
        <nav aria-label="Main">
          <SidebarMenu className="gap-0.5">
            <NavItem
              active={onSweepsPage}
              href="/"
              icon={<TextAlignStartIcon aria-hidden="true" strokeWidth={1.8} />}
              label="Sweeps"
            />
            <NavItem
              active={isUnder(pathname, "/training")}
              count={
                trainingCount === undefined ? undefined : String(trainingCount)
              }
              href="/training"
              icon={<DatabaseIcon aria-hidden="true" strokeWidth={1.8} />}
              label="Training data"
            />
            <NavItem
              active={isUnder(pathname, "/judge")}
              href="/judge"
              icon={<ScaleIcon aria-hidden="true" strokeWidth={1.8} />}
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
                icon={<PencilIcon aria-hidden="true" strokeWidth={1.8} />}
                label="Grade by hand"
              />
            ) : null}
          </SidebarMenu>
        </nav>
        {recentSweeps.length > 0 ? (
          <SidebarGroup className="p-0">
            <SidebarGroupLabel className="text-faint h-auto px-2.5 pb-1.5 text-xs font-normal">
              Recent sweeps
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu className="gap-0.5">
                {recentSweeps.map((sweep) => {
                  const active = isUnder(pathname, sweep.href);
                  return (
                    <SidebarMenuItem key={sweep.id}>
                      <SidebarMenuButton
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          navButtonClass,
                          "data-active:border-sidebar-border data-active:bg-card border border-transparent"
                        )}
                        isActive={active}
                        render={<Link href={sweep.href} />}
                      >
                        <span>{sweep.label}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ) : null}
      </SidebarContent>
    </Sidebar>
  );
}
