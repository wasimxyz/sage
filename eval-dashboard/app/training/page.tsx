import type { Metadata } from "next";

import { TrainingPage } from "@/components/training-page";

export const metadata: Metadata = { title: "Training data · Sage evals" };

function first(value: string | string[] | undefined): string | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  return text === undefined || text.length === 0 ? undefined : text;
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const search = await searchParams;
  return (
    <TrainingPage
      search={{
        setup: first(search.setup),
        sweep: first(search.sweep),
        type: first(search.type),
        view: first(search.view),
      }}
    />
  );
}
