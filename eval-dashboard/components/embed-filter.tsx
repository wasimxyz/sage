"use client";

import { useRouter, useSearchParams } from "next/navigation";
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
  const search = useSearchParams();
  const items = options.map((option) => ({
    label: option,
    value: option,
  }));
  const handleChange = useCallback(
    (next: string) => {
      // Keep the rest of the address, such as the sweep filters.
      const query = new URLSearchParams(search.toString());
      query.set("embed", next);
      router.push(`/?${query.toString()}`);
    },
    [router, search]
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
