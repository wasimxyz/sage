"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";

export default function EvalReportsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex flex-col items-start gap-4">
      <h2 className="text-base font-semibold">Could not load eval reports</h2>
      <p className="text-muted-foreground">{error.message}</p>
      <Button onClick={reset} type="button">
        Try again
      </Button>
    </div>
  );
}
