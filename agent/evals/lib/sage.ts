import { readSageJson, sageFetch } from "../../agent/lib/sage.ts";

export interface JournalHit {
  date: string;
  id: number;
  score: number;
  snippet: string;
  title: string;
}

export async function searchJournal(
  query: string,
  limit = 5,
  range?: { from: string; to: string }
): Promise<JournalHit[]> {
  const payload = await postJson("/journal/search", {
    limit,
    query,
    ...range,
  });
  return arrayOf(payload, "entries", (item) => {
    if (
      item === null ||
      typeof item !== "object" ||
      !("id" in item) ||
      typeof item.id !== "number" ||
      !("title" in item) ||
      typeof item.title !== "string" ||
      !("date" in item) ||
      typeof item.date !== "string" ||
      !("snippet" in item) ||
      typeof item.snippet !== "string"
    ) {
      return null;
    }
    const score =
      "score" in item && typeof item.score === "number" ? item.score : 0;
    return {
      date: item.date,
      id: item.id,
      score,
      snippet: item.snippet,
      title: item.title,
    };
  });
}

async function postJson(
  pathname: string,
  body: { from?: string; limit: number; query: string; to?: string }
): Promise<unknown> {
  const response = await sageFetch(pathname, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  return readSageJson(response);
}

function arrayOf<T>(
  payload: unknown,
  key: string,
  map: (item: unknown) => T | null
): T[] {
  if (
    payload === null ||
    typeof payload !== "object" ||
    !(key in payload) ||
    !Array.isArray((payload as Record<string, unknown>)[key])
  ) {
    return [];
  }
  const rows: T[] = [];
  for (const item of (payload as Record<string, unknown>)[key] as unknown[]) {
    const mapped = map(item);
    if (mapped !== null) {
      rows.push(mapped);
    }
  }
  return rows;
}
