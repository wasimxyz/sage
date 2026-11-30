# Dream

This page explains Dream, the job that catches up on entries and chats that changed since its last run. It covers what Dream does in each build, how you start it, and what the sidebar shows while it runs. The code is `src/dream.zig`, with `src/topics.zig` for the names step, and the sidebar button is `frontend/src/components/dream-nav.tsx`.

## What Dream does

Dream does different work depending on whether the build has memory on. [Memories](agent/memories.md) explains that build option.

In every build, Dream:

- Refreshes stale embeddings for each changed entry, in chunks of about 1,200 bytes
- Writes a short summary of each changed entry and embeds it. Chat ranks each entry by the better of its summary and its chunks, so an entry with no summary can still show up in a search by meaning. A search by date lists it either way.
- Writes a short title for each changed chat from its last four User and Sage messages. It skips chats you renamed.
- Writes a summary of each changed chat and embeds it. Chat lists these summaries when it looks up the chats from a time.
- Embeds the User and Sage messages of each chat that the Chat screen hasn’t indexed yet, up to 1,024 per chat. [Chat storage](agent/storage.md#the-message-index) explains the index.

In a memory build, Dream also:

- Extracts up to 8 profile sentences, 12 facts, and 12 events from each changed entry and chat, as [Extracting memories](#extracting-memories) explains
- Embeds each new fact and event, with no prefix. Profile sentences are not embedded.
- Lists the people, places, pets, and projects that each changed entry or chat names, and records which sources mention which topic, as [Reading names](#reading-names) explains

## Embedding prefixes

`nomic-embed-text` reads a stored passage and a search query differently, and Ollama adds nothing to tell them apart. So Sage puts a prefix in front of each text it embeds:

- `search_document: ` for an entry chunk, an entry summary, a chat message, and a chat summary
- `search_query: ` for the query of a search of entries or chats

Another embedding model gets no prefix, and neither do fact and event vectors or the queries that search them. Both go away with the old memory types.

A change to the prefixes means embedding everything again. Migration `0027_embed_prefixes.sql` did that for the first ones: it cleared the chunk and chat message vectors, and set each stored summary’s `embed_version` to 0.

The pass that runs when Sage loads your entries embeds them again, with no model but the embedding model. A summary keeps its text, and only its vector is made again, so Dream does not summarize the entry again. Until then, search skips that summary and counts it as one it can’t compare.

## Extracting memories

In a memory build, each extraction call tells the model what it needs to read the text well:

- **The day**: the prompt says “The text is dated YYYY-MM-DD; resolve relative dates from it.” For an entry, that is the entry’s date. For a chat, it is the day the chat started on this Mac’s clock, so a chat begun at 11 pm is not dated the next day. An event with no date of its own gets that day too.
- **What the user said**: an entry is read whole. A chat is read from its User messages only, so a fact that Sage repeated from memory is not saved again with the chat as its source.
- **The shape of the answer**: Sage sends the JSON schema in the request’s `format`, and the prompt shows the same schema and two short examples, one of them empty.
- **Steady settings**: temperature 0, a fixed seed, and a cap of 2,048 tokens on the reply.

Summaries and titles keep Ollama’s own settings.

## Reading names

In a memory build, Dream lists the names in each changed entry or chat. A name is a person, a place, a pet, or a project. [Memories](agent/memories.md#topics-and-mentions) says what Sage keeps from them.

- **What it reads**: only your own words, which are an entry whole or the User messages of a chat. Sage cuts the text into windows of about 8 KiB at paragraph breaks, asks about each, and joins the answers. A source of more than 32 windows is read up to there.
- **The shape of the answer**: Sage sends a JSON schema in the request’s `format`. The prompt shows the same schema and three examples, one of them empty. A window lists at most 24 names, each with a kind and up to 3 other names the text gives it.
- **Steady settings**: temperature 0, a fixed seed, and a cap of 1,024 tokens on the reply. Sage adds the labels `Text:` and `JSON:` around the window, so a prompt file cannot leave them out.
- **What Sage keeps**: a name only when its window holds it as a whole word. A name that starts with a capital must match the capitals, so Will is not the verb in “I will go”. A possessive such as “Mom’s” holds the name Mom.
- **Words without spaces**: Han characters and kana each count as a word, as they do in search, so a Chinese or Japanese name needs no spaces around it. A space in a name matches a line break or several spaces too.
- **What Sage drops**: an other name that its window does not hold, and the names I, me, Sage, and User. A reply that holds no names, or none the text holds, ends with no topics.

Sage then matches each kept name to a topic it already has. A name matches a topic’s name or other name, ignoring case and a possessive. Hidden topics count too, and a hidden topic’s name adds no mention and makes no new topic.

A name that matches nothing makes a new topic, with the other names the text gave it. One write then does the rest, for that source alone:

1. It replaces the source’s mentions. Each is dated by the entry’s date, or by the local day of the chat’s newest User message, or the day the chat began when its messages carry no time.
2. It deletes each topic Dream made that no source mentions now, with its other names. A topic you pinned or hid stays, and so does one you made.
3. It marks the source as read by this step.

The write is dropped when the source was saved after Dream read it, and the source stays pending for the next Dream. A lock or a delete during the step drops the item too, so a source is never marked read after half its text.

## What counts as changed

An entry or chat is pending when its `updated_at` is newer than the time Dream last finished it. Dream records that time per source in the `dream_state` table.

- Saving an entry bumps its `updated_at`.
- Saving a chat bumps its `updated_at` only when the transcript changes. Reopening a chat or changing its model does not.
- A chat with no User or Sage text is skipped until its transcript changes.

Dream also repairs sources whose embeddings or summaries are missing, for example after Settings > Data deletes them. That repair does not extract memories again.

In a memory build, a source is pending for names too, in two cases:

- Its text changed, so Dream extracts it again and reads its names again.
- No Dream has read its names, or one read them with an older version of the names step. `dream_state.scan_version` records the version.

The second case reads the names alone and leaves the source’s facts and events as they are. It is how a journal that already had memories gets its topics. A build with memory off lists no names work, so the sidebar dot clears in it.

## How a run works

1. You click Dream in the sidebar and confirm.
2. `dream.start` checks that Ollama is running and that the summary and embedding models are pulled.
3. Sage lists the pending entries and chats, entries first, and answers with how many there are in all.
4. A worker thread handles one item at a time, and the loop thread saves each result.
5. The sidebar shows Dreaming… with a ring that fills from `dream:progress` events, and hovering the row shows the percent complete.
6. A message reports how many facts and events Dream saved, and how many items failed.

Sage lists at most 4,096 sources at a time, because the store refuses a longer list. When a batch runs out, it lists the next one after the last source of the batch, so one run reaches every pending source. A source that fails stays pending for the next Dream.

The summary model is `qwen3.5:9b` unless `SAGE_SUMMARY_MODEL` names another one. Each call has its own time limit: 10 seconds for the status check, 2 minutes for an embedding or a title, and 5 minutes for a summary, an extraction, or one window of names.

## Swapping the prompts in eval builds

Dream’s prompts are five constants in `src/ollama.zig`: the entry summary, the chat summary, the chat title, the memory extraction, and the names. A build compiled with `-Dautomation=true`, like the one `make eval` runs, can replace them. Packaged builds and `make dev` cannot.

`SAGE_EVAL_DREAM_PROMPTS` names a folder. It may hold any of these files:

- `summary.md`: the entry summary prompt
- `chat-summary.md`: the chat summary prompt
- `chat-title.md`: the chat title prompt
- `extract.md`: the memory extraction prompt
- `names.md`: the names prompt

Each file replaces the matching prompt, and a missing file keeps the built-in one. `extract.md` replaces the prompt text only. The JSON schema in `format` stays fixed, and Sage still adds the line that names the day the text is dated, so a file cannot leave either out. `names.md` works the same way: the schema stays fixed, and Sage still adds the `Text:` and `JSON:` labels. Sage reads the folder once, at startup, so the prompts hold for the whole run.

Sage cuts any spaces and newlines off the end of a file and adds one blank line, as the built-in prompts end. A file with or without a final newline gives the same prompt.

If Sage cannot open the folder, or cannot read a file, it logs one line and keeps the built-in prompt. An empty file or one of 64 KiB or more does the same.

Other builds compile this code out, so they never look at the variable. `src/main.zig` gates `zero://inline` with the same build flag.

The eval suite sets the variable for you. A sweep lists folders from `agent/evals/content/dream-prompts/` in `dreamPrompts`, and the runner points the Sage it starts at each one. [Grading Dream](evals/dream.md#comparing-dream-prompts) explains how to compare prompts.

## The sidebar dot

While Dream is idle, a blue dot sits at the right edge of the Dream item when there is work to do. `dream.status` counts that work with the same query `dream.start` uses, so the dot matches what a run would do.

In a memory build the dot also shows names Dream has not read yet, as [What counts as changed](#what-counts-as-changed) explains.

Edits to entries and chats do not reach the Dream provider, so it asks again every 15 seconds. The dot can take that long to appear after an edit. A hidden window skips the check and runs it once when it comes back.

Hover Dream to see when it last finished. While Dream runs, a ring takes the dot’s place and fills as Dream works, and hovering shows the percent complete, such as “42% complete”.

## When Dream cannot run

- **Local AI is down**: Dream reads the same check as Chat, every 4s. When that check says local AI is down, clicking Dream opens a dialog titled “Local AI isn’t running”, with a “Start local AI” button. Once local AI answers, the dialog asks you to confirm the Dream.
- **A model is missing**: Dream stops with a message such as “The summary model is not downloaded. Download qwen3.5:9b in Settings › Models.”
- **Sage is locked**: `dream.start` and `dream.status` answer “Sage is locked.”
- **Sage locks during a Dream**: the Dream stops with “Dream stopped because Sage locked.” The item in flight finishes, but Dream drops its result. Items done before the lock stay saved, and the next Dream does the rest.

The Dream dialog, the Chat screen, and Settings > Models can start local AI for you, as [Models](models.md#when-ollama-is-not-running) explains.

## When data is deleted

Every action in Settings > Data cancels a running Dream. A Dream item that started before a delete does not write the deleted rows back. Deleting an entry or a chat also deletes the memories and mentions Dream wrote from it, as [Memories](agent/memories.md#when-you-delete-a-journal-entry-or-a-chat) explains.

## Bridge commands

- `dream.start`: checks Ollama and the models, then starts a run and answers with the number of items
- `dream.status`: whether a run is going, how many items are done out of the total, when Dream last finished, and how many items are pending
