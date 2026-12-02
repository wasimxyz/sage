"use client";

import Form from "next/form";
import { type FormEvent, type ReactNode, useCallback } from "react";

import { cn } from "@/lib/utils";

/**
 * A form that sends its choices in the address, with the GET method, and
 * sends them again each time one changes. Without script the Apply button
 * sends them. Other parts of the address go in hidden inputs, so they stay.
 */
export function AutoSubmitForm({
  action,
  children,
  className,
  scroll = true,
}: {
  action: string;
  children: ReactNode;
  className?: string;
  /** Set it to false to keep the scroll position when the choice sends. */
  scroll?: boolean;
}) {
  const handleChange = useCallback((event: FormEvent<HTMLFormElement>) => {
    event.currentTarget.requestSubmit();
  }, []);
  return (
    <Form
      action={action}
      className={cn("flex flex-wrap items-center gap-2", className)}
      onChange={handleChange}
      scroll={scroll}
    >
      {children}
      <noscript>
        <button
          className="bg-primary text-primary-foreground h-9 rounded-lg px-3 text-[13px] font-semibold"
          type="submit"
        >
          Apply
        </button>
      </noscript>
    </Form>
  );
}
