import {
  BotIcon,
  CpuIcon,
  DatabaseIcon,
  LockIcon,
  type LucideIcon,
  MicIcon,
  MoonStarIcon,
} from "lucide-react";
import { type ReactNode, useCallback } from "react";

import { AgentSettings } from "@/components/settings-agent";
import { useSettings } from "@/components/settings-context";
import { DataSettings } from "@/components/settings-data";
import { DictationSettings } from "@/components/settings-dictation";
import { DreamSettings } from "@/components/settings-dream";
import { ModelsSettings } from "@/components/settings-models";
import { SecuritySettings } from "@/components/settings-security";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { SidebarGroupLabel } from "@/components/ui/sidebar";
import type { SettingsTab } from "@/lib/route";
import { cn } from "@/lib/utils";

// The sections in `settingsTabs` order, under headings drawn like the
// sidebar's date headings.
const groups = [
  {
    items: [
      { icon: BotIcon, id: "agent", label: "Agent" },
      { icon: MoonStarIcon, id: "dream", label: "Dream" },
      { icon: MicIcon, id: "dictation", label: "Dictation" },
      { icon: CpuIcon, id: "models", label: "Models" },
    ],
    label: "Local AI",
  },
  {
    items: [
      { icon: LockIcon, id: "security", label: "Security" },
      { icon: DatabaseIcon, id: "data", label: "Data" },
    ],
    label: "Privacy",
  },
] as const satisfies readonly {
  items: readonly { icon: LucideIcon; id: SettingsTab; label: string }[];
  label: string;
}[];

/**
 * Settings opens as a dialog over the screen you were on, with its sections
 * down the left and the open one on the right. Esc, the close button, or a
 * click outside closes it.
 */
export function SettingsDialog() {
  const {
    actions: { setOpen },
    state: { open },
  } = useSettings();
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogContent className="flex h-[min(40rem,calc(100vh-4rem))] w-full max-w-4xl flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
        {/* As tall as the close button's row, so the two line up. */}
        <div className="flex h-11 shrink-0 items-center border-b pr-12 pl-4">
          <DialogTitle>Settings</DialogTitle>
        </div>
        <div className="flex min-h-0 flex-1">
          <SettingsNav />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <SettingsPanes />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SettingsNav() {
  const {
    actions: { setTab },
    state: { tab },
  } = useSettings();
  return (
    <nav
      aria-label="Settings sections"
      className="flex w-48 shrink-0 flex-col border-r p-2"
    >
      {groups.map((group, index) => (
        <SettingsNavGroup
          first={index === 0}
          key={group.label}
          label={group.label}
        >
          {group.items.map(({ icon: Icon, id, label }) => (
            <SettingsNavItem
              active={tab === id}
              id={id}
              key={id}
              label={label}
              onSelect={setTab}
            >
              <Icon />
            </SettingsNavItem>
          ))}
        </SettingsNavGroup>
      ))}
    </nav>
  );
}

/** A heading and its sections, spaced like the sidebar's date groups. */
function SettingsNavGroup({
  children,
  first,
  label,
}: {
  children: ReactNode;
  first: boolean;
  label: string;
}) {
  return (
    <div className={cn("flex flex-col gap-px", !first && "pt-2")}>
      <SidebarGroupLabel>{label}</SidebarGroupLabel>
      {children}
    </div>
  );
}

function SettingsNavItem({
  active,
  children,
  id,
  label,
  onSelect,
}: {
  active: boolean;
  children: ReactNode;
  id: SettingsTab;
  label: string;
  onSelect: (tab: SettingsTab) => void;
}) {
  const handleClick = useCallback(() => onSelect(id), [id, onSelect]);
  return (
    <Button
      aria-current={active ? "page" : undefined}
      className={cn(
        "hover:bg-foreground/6 dark:hover:bg-foreground/6 h-8 w-full justify-start gap-2 px-2",
        // A step darker than the fields' gray in light mode, and lighter in
        // dark mode.
        active &&
          "bg-foreground/10 hover:bg-foreground/10 dark:bg-foreground/12 dark:hover:bg-foreground/12"
      )}
      onClick={handleClick}
      variant="ghost"
    >
      {children}
      {label}
    </Button>
  );
}

function SettingsPanes() {
  const {
    state: { tab },
  } = useSettings();
  return (
    <>
      {/* Agent stays mounted so unsaved text survives a section switch. */}
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col",
          tab !== "agent" && "hidden"
        )}
      >
        <AgentSettings />
      </div>
      {tab === "agent" ? null : (
        <div className="flex min-h-0 flex-1 flex-col">
          <SettingsPane tab={tab} />
        </div>
      )}
    </>
  );
}

function SettingsPane({ tab }: { tab: Exclude<SettingsTab, "agent"> }) {
  if (tab === "security") {
    return <SecuritySettings />;
  }
  if (tab === "models") {
    return <ModelsSettings />;
  }
  if (tab === "dream") {
    return <DreamSettings />;
  }
  if (tab === "dictation") {
    return <DictationSettings />;
  }
  return <DataSettings />;
}
