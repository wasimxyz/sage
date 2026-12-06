import { defineTool } from "eve/tools";
import { z } from "zod";

import { labelEntryIds } from "../lib/ids";
import { readSageJson, sageFetch } from "../lib/sage";
import { shapeQueryResult, shapeRangeResult } from "../lib/search-result";
import { rangeFromWhen, todayFromEnv } from "../lib/when";

const searchLimit = 5;
const listLimit = 10;

export default defineTool({
  description:
    'Find journal entries by meaning, by time, or both. Pass query to search by meaning and by its words, so a name or a rare word finds the entries that hold it. Pass when to pick a time: copy the user\'s own words, such as "last week", "in March", or "recently". With when and no query, you get what they wrote in that time. Each entry has an id such as entry-12, a title, a date, and a snippet; call get_journal_entry with an id to read one in full. A search leaves out entries that are far from the query in meaning and hold none of its words. If a search comes back empty with no note and the user expects a match, suggest Dream in the sidebar.',
  async execute({ limit, query, when }) {
    const text = query?.trim() ?? "";
    const today = todayFromEnv();
    const range = rangeFromWhen(when ?? "", today);
    if (text.length === 0 && range === null) {
      throw new Error(
        "Pass query to search by meaning, when to pick a time, or both."
      );
    }
    const response = await sageFetch("/journal/search", {
      body: JSON.stringify({
        limit: limit ?? (text.length > 0 ? searchLimit : listLimit),
        ...(text.length > 0 ? { query: text } : {}),
        ...(range === null ? {} : { from: range.from, to: range.to }),
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    const payload = labelEntryIds(await readSageJson(response));
    if (range !== null) {
      return shapeRangeResult({
        hasQuery: text.length > 0,
        payload,
        range,
        today,
      });
    }
    return shapeQueryResult(payload);
  },
  inputSchema: z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(25)
      .optional()
      .describe("How many entries to return."),
    query: z
      .string()
      .optional()
      .describe(
        "What to look for, by meaning and by its words. Leave out to list what the user wrote in the time."
      ),
    when: z
      .string()
      .optional()
      .describe(
        'The time to look at, in the user\'s own words, such as "last week" or "in March". Dates also work: YYYY-MM-DD..YYYY-MM-DD.'
      ),
  }),
});
