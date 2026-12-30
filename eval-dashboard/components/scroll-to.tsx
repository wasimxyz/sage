"use client";

import { useEffect } from "react";

/** Scrolls the page to an element once it is there. It covers an address that names the element with no #. */
export function ScrollTo({ id }: { id: string }) {
  useEffect(() => {
    document
      .querySelector(`#${CSS.escape(id)}`)
      ?.scrollIntoView({ block: "start" });
  }, [id]);
  return null;
}
