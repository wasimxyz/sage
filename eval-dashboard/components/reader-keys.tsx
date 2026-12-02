"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { isTypingTarget } from "@/lib/is-typing-target.ts";

/**
 * J opens the next item and K the previous one, as the Failures list says. It
 * leaves a key alone when you are typing in a field or hold a modifier, so the
 * D hotkey for the theme and the browser's own shortcuts keep working.
 */
export function ReaderKeys({
  next,
  previous,
}: {
  next?: string;
  previous?: string;
}) {
  const router = useRouter();
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isTypingTarget(event.target)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "j" && next !== undefined) {
        router.push(next);
      } else if (key === "k" && previous !== undefined) {
        router.push(previous);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [next, previous, router]);
  return null;
}
