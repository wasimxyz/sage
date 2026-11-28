import type { ReactNode } from "react";

import { ScrollArea } from "@/components/ui/scroll-area";

/**
 * Text fields in Settings have a gray fill and no border, so they stand out
 * on the dialog, the same gray as a secondary button.
 */
export const settingsFieldClassName =
  "border-transparent bg-foreground/8 dark:bg-foreground/10";

/** A dropdown also darkens on hover, like a secondary button. */
export const settingsSelectClassName = `${settingsFieldClassName} hover:bg-foreground/12 dark:hover:bg-foreground/14`;

/**
 * One section of the Settings dialog: its title and description over its
 * rows. It scrolls on its own, so the list of sections stays put.
 */
export function SettingsSection({
  children,
  description,
  title,
}: {
  children: ReactNode;
  description?: string;
  title: string;
}) {
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="px-6 pt-4 pb-8">
        <div className="flex h-8 items-center">
          <h3 className="min-w-0 truncate text-base font-medium">{title}</h3>
        </div>
        {description ? (
          <p className="text-muted-foreground text-sm">{description}</p>
        ) : null}
        {children}
      </div>
    </ScrollArea>
  );
}
