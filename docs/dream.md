# Dream

This page explains Dream, the job that catches up on entries and chats that changed since its last run. It covers what Dream does in each build, how you start it, and what the sidebar shows while it runs. The code is `src/dream.zig`, and the sidebar button is `frontend/src/components/dream-nav.tsx`.

## What Dream does

Dream does different work depending on whether the build has memory on. [Memories](agent/memories.md) explains that build option.

In every build, Dream:

- Refreshes stale embeddings for each changed entry
- Writes a short summary of each changed entry and embeds it. Chat ranks these summaries when it searches by meaning, so an entry with no summary cannot show up in that search. A search by date still lists it.
- Writes a short title for each changed chat from its last four User and Sage messages. It skips chats you renamed.
- Writes a summary of each changed chat and embeds it. Chat lists these summaries when it looks up the chats from a time.
- Embeds the User and Sage messages of each chat that the Chat screen hasn’t indexed yet, up to 1,024 per chat. [Chat storage](agent/storage.md#the-message-index) explains the index.

In a memory build, Dream also:

- Extracts up to 8 profile sentences, 12 facts, and 12 events from each changed entry and chat
- Embeds each new fact and event. Profile sentences are not embedded.

## What counts as changed

An entry or chat is pending when its `updated_at` is newer than the time Dream last finished it. Dream records that time per source in the `dream_state` table.

- Saving an entry bumps its `updated_at`.
- Saving a chat bumps its `updated_at` only when the transcript changes. Reopening a chat or changing its model does not.
- A chat with no User or Sage text is skipped until its transcript changes.

Dream also repairs sources whose embeddings or summaries are missing, for example after Settings > Data deletes them. That repair does not extract memories again.

## How a run works

1. You click Dream in the sidebar and confirm.
2. `dream.start` checks that Ollama is running and that the summary and embedding models are pulled.
3. Sage lists the pending entries and chats, entries first, and answers with how many there are in all.
4. A worker thread handles one item at a time, and the loop thread saves each result.
5. The sidebar shows Dreaming… with a ring that fills from `dream:progress` events, and hovering the row shows the percent complete.
6. A message reports how many facts and events Dream saved, and how many items failed.

Sage lists at most 4,096 sources at a time, because the store refuses a longer list. When a batch runs out, it lists the next one after the last source of the batch, so one run reaches every pending source. A source that fails stays pending for the next Dream.

The summary model is `qwen3.5:9b` unless `SAGE_SUMMARY_MODEL` names another one. Each call has its own time limit: 10 seconds for the status check, 2 minutes for an embedding or a title, and 5 minutes for a summary or an extraction.

## Swapping the prompts in eval builds

Dream’s prompts are four constants in `src/ollama.zig`: the entry summary, the chat summary, the chat title, and the memory extraction. A build compiled with `-Dautomation=true`, like the one `make eval` runs, can replace them. Packaged builds and `make dev` cannot.

`SAGE_EVAL_DREAM_PROMPTS` names a folder. It may hold any of these files:

- `summary.md`: the entry summary prompt
- `chat-summary.md`: the chat summary prompt
- `chat-title.md`: the chat title prompt
- `extract.md`: the memory extraction prompt

Each file replaces the matching prompt, and a missing file keeps the built-in one. Sage reads the folder once, at startup, so the prompts hold for the whole run.

Sage cuts any spaces and newlines off the end of a file and adds one blank line, as the built-in prompts end. A file with or without a final newline gives the same prompt.

If Sage cannot open the folder, or cannot read a file, it logs one line and keeps the built-in prompt. An empty file or one of 64 KiB or more does the same.

Other builds compile this code out, so they never look at the variable. `src/main.zig` gates `zero://inline` with the same build flag.

The eval suite sets the variable for you. A sweep lists folders from `agent/evals/content/dream-prompts/` in `dreamPrompts`, and the runner points the Sage it starts at each one. [Grading Dream](evals/dream.md#comparing-dream-prompts) explains how to compare prompts.

## The sidebar dot

While Dream is idle, a blue dot sits at the right edge of the Dream item when there is work to do. `dream.status` counts that work with the same query `dream.start` uses, so the dot matches what a run would do.

Edits to entries and chats do not reach the Dream provider, so it asks again every 15 seconds. The dot can take that long to appear after an edit. A hidden window skips the check and runs it once when it comes back.

Hover Dream to see when it last finished. While Dream runs, a ring takes the dot’s place and fills as Dream works, and hovering shows the percent complete, such as “42% complete”.

## When Dream cannot run

- **Local AI is down**: Dream reads the same check as Chat, every 4s. When that check says local AI is down, clicking Dream opens a dialog titled “Local AI isn’t running”, with a “Start local AI” button. Once local AI answers, the dialog asks you to confirm the Dream.
- **A model is missing**: Dream stops with a message such as “The summary model is not downloaded. Download qwen3.5:9b in Settings › Models.”
- **Sage is locked**: `dream.start` and `dream.status` answer “Sage is locked.”
- **Sage locks during a Dream**: the Dream stops with “Dream stopped because Sage locked.” The item in flight finishes, but Dream drops its result. Items done before the lock stay saved, and the next Dream does the rest.

The Dream dialog, the Chat screen, and Settings > Models can start local AI for you, as [Models](models.md#when-ollama-is-not-running) explains.

## When data is deleted

Every action in Settings > Data cancels a running Dream. A Dream item that started before a delete does not write the deleted rows back. Deleting an entry or a chat also deletes the memories Dream wrote from it, as [Memories](agent/memories.md#when-you-delete-a-journal-entry-or-a-chat) explains.

## Bridge commands

- `dream.start`: checks Ollama and the models, then starts a run and answers with the number of items
- `dream.status`: whether a run is going, how many items are done out of the total, when Dream last finished, and how many items are pending
