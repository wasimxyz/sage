"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback } from "react";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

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
  const onValueChange = useCallback(
    (next: string | null) => {
      if (typeof next !== "string") {
        return;
      }
      // Keep the rest of the address, such as the sweep filters.
      const query = new URLSearchParams(search.toString());
      query.set("embed", next);
      router.push(`/?${query.toString()}`);
    },
    [router, search]
  );

  return (
    <div className="flex items-center gap-2">
      <span className="text-muted-foreground text-sm">Embeddings</span>
      <Select items={items} onValueChange={onValueChange} value={value}>
        <SelectTrigger size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          <SelectGroup>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}
