import { defineTool } from "eve/tools";
import { z } from "zod";

import { entryPart } from "../lib/entry-parts";
import { chatId, labelEntryIds, readId } from "../lib/ids";
import { readSageJson, sageFetch } from "../lib/sage";

export default defineTool({
  description:
    "Fetch one journal entry by id, such as entry-12, and return its decrypted title, date, and body. A very long entry comes in parts, and the result says how to read the next one. Use search_journal first when you do not already have an id.",
  async execute({ id, part }) {
    const source = readId(id);
    if (source === null) {
      throw new Error(
        'Entry ids look like "entry-12". Use one from search_journal.'
      );
    }
    if (source.kind === "chat") {
      throw new Error(
        `${chatId(source.id)} is a chat, not a journal entry. Call get_chat with it.`
      );
    }
    const response = await sageFetch(`/journal/entry/${source.id}`);
    return entryPart(labelEntryIds(await readSageJson(response)), part);
  },
  inputSchema: z.object({
    id: z
      .union([z.string(), z.number().int().positive()])
      .describe('The entry id from search_journal, such as "entry-12".'),
    part: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        "Which part of a very long entry to read. Leave it out unless an earlier result gave a part number."
      ),
  }),
});
