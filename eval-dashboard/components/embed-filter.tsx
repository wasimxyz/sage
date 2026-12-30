"use client";

import { useRouter } from "next/navigation";
import { useCallback } from "react";

import { ChoiceSelect } from "@/components/choice-select";

export function EmbedFilter({
  options,
  value,
}: {
  options: string[];
  value: string;
}) {
  const router = useRouter();
  const items = options.map((option) => ({
    label: option,
    value: option,
  }));
  const handleChange = useCallback(
    (next: string) => {
      router.push(`/runs?${new URLSearchParams({ embed: next })}`);
    },
    [router]
  );

  return (
    <div className="flex items-center gap-2">
      <span aria-hidden="true" className="text-muted-foreground text-sm">
        Embeddings
      </span>
      <ChoiceSelect
        label="Embeddings"
        onValueChange={handleChange}
        options={items}
        value={value}
      />
    </div>
  );
}
