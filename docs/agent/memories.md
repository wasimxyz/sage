# Memories

This page explains the optional memory feature: the three kinds of memory, how Dream writes them, how Chat reads them, and how your edits stay after Dream. It also covers the topics and mentions that Dream records, which nothing shows yet. The code is the memory section of `src/journal.zig`, plus `src/dream.zig`, `src/topics.zig`, `agent/agent/memory/`, and `frontend/src/components/memories-screen.tsx`.

A memory build keeps profile facts about you, topic facts about people and subjects, and dated events. Dream writes them from journal entries and chats. You can add and edit them on the Memories screen, and Chat can recall them when it answers.

## Turning memory on

Memory is off by default. Add `SAGE_MEMORY=true` in front of `make dev`, `make build`, or `make package-local` to build with memory on.

The value is compiled into Sage, so changing it takes a new build. `make package` refuses it, because its app opens your real journal, and the next build with memory off would delete your chats.

With memory off, Sage hides the Memories screen and rejects memory commands. Dream skips memory extraction. Chat summaries and the message index that `search_chats` reads stay on in every build.

When a new build turns memory off:

1. Sage waits until you unlock, then records that a reset is pending.
2. It deletes saved conversations, memory rows, and eve workflow files, including the development store under `agent/.eve/`.
3. It rebuilds the SQLite file, then records that memory is off.
4. It starts Chat.

If cleanup or the rebuild fails, Chat stays unavailable and the next launch tries the reset again. Journal entries, their embeddings and summaries, and their Dream times stay. The reset also runs the first time an off build starts with no saved mode.

When a new build turns memory on, Sage records a pending refresh and clears Dream times. The next Dream can then extract memories from existing entries and chats. It reuses the current journal embeddings and summaries.

A build that finds no saved mode skips the refresh. The next Dream then reads the names of the sources it already dreamed, and leaves their memories alone, as [Dream](../dream.md#what-counts-as-changed) explains.

## Memory types

Profile and topic facts live in `semantic_fact`, and events live in `episodic_event`. Every row records its source: a journal entry, a chat, or you.

- **Profile**: lasting sentences about you, such as identity and preferences. Profile sits under one subject, You, and has no embedding.
- **Facts**: lasting sentences about a subject, such as a person, a relationship, or a topic. Each fact has an embedding, so Chat can find it by meaning.
- **Events**: specific things that happened, with a date. Each event has an embedding too.

## How Dream writes memories

In a memory build, [Dream](../dream.md) extracts memories from each changed entry or chat:

1. It asks the summary model for up to 8 profile sentences, 12 facts, and 12 events. The model reads an entry whole, or only the User messages of a chat, and is told the day the text was written. [Dream](../dream.md#extracting-memories) lists the request’s settings.
2. It embeds each new fact and event, with no task prefix.
3. It saves the rows, skipping any that match a row you pinned or hid.

[How your edits stay after Dream](#how-your-edits-stay-after-dream) covers that last step.

## Topics and mentions

In a memory build, Dream also records topics. A topic is a person, a place, a pet, or a project that your entries and chats name. No screen lists topics yet, Chat does not read them, and no bridge command or route returns them.

Each topic has a name, a kind, and other names the text gave it, such as a nickname. Dream makes a topic with the origin `dream`. A topic can be pinned or hidden, and a hidden topic is never made again.

A mention says that one entry or chat names one topic, and on which day. The day is the entry’s date, or the local day of the chat’s newest User message. [Dream](../dream.md#reading-names) explains how it finds names and matches them to topics.

- **Replaced each time**: Dream replaces a source’s mentions whenever it reads the source.
- **Deleted when nothing mentions them**: a topic Dream made that no source mentions is deleted with its other names. A pinned or hidden topic, and one you made, stays.
- **Ids are never reused**: Chat will name a topic by its id. `topic_id_counter` holds the highest id given out.
- **Encrypted**: with encryption on, a topic’s name and each other name are ciphertext. [Encryption at rest](../security/encryption.md#what-stays-readable) lists what stays readable.
- **Matched in memory**: to match a name, Dream keeps every topic’s name and other names decrypted in memory. Sage drops them when it locks, when a topic changes, and when you delete data.

## How Chat uses memories

A memory build reads memories in three ways, and leaves out hidden rows:

- When a session starts, Chat adds up to 50 profile sentences to the system prompt, newest first.
- When you send a message, Chat searches facts and events by meaning and adds the top five of each to the turn. A message of fewer than 6 words is searched together with your message before it. A fact or event that scores under 0.52 is left out.
- The agent can call `facts__search_memories` to search facts and events together. Each hit names its source as `entry-12`, `chat-12`, or `you`. The agent can read an entry source with `get_journal_entry` and a chat source with `get_chat`.

## The Memories screen

In a memory build, the Memories row in the sidebar’s Chat tab, under New chat and Search, opens the Memories screen. While it is open, the Chat tab stays current and the Memories row is highlighted.

The screen has two tabs of its own, Facts and Events, and both read the same rows Chat searches. Its addresses are `#/memories`, `#/memories/facts`, and `#/memories/profile` for Facts, and `#/memories/events` for Events.

The Facts tab has two sections:

- **Profile**: the sentences about you, grouped under You
- **Topics**: the facts, grouped by subject

Each section shows one row per subject, with its newest sentence and when that subject last changed. Opening a subject shows every sentence in a panel beside the list. Edit lets you add, change, or remove that subject’s sentences, and Delete removes all of them.

The Events tab groups events by how long ago they happened, newest first:

- Recent events are grouped by week, older ones by month, then by year, with titles such as 1 week ago or 2 months ago.
- Events with no date go last, under No date.
- Each row shows the event text and date. When Dream extracted the event, a From line names the entry or chat.

Click an event to edit it. Delete is in that dialog.

## Adding and editing memories

Rows you add or edit are treated differently from rows Dream wrote:

- A row you add is marked as yours and pinned, so later Dream runs keep it.
- Editing a Dream row pins it, and the first edit saves Dream’s original wording.
- Deleting a Dream row hides it instead of removing it, so the same extraction does not come back.
- Deleting a row you added removes it.

Facts and events are embedded when you save them, with no task prefix, so the Ollama server must be running. Otherwise the save fails with “Local AI is not running.” Profile sentences save without Ollama.

## How your edits stay after Dream

When Dream runs again on an entry or chat, it:

1. Collects the current and original wording of that source’s pinned and hidden rows.
2. Deletes the source’s unpinned rows.
3. Skips any extraction whose wording matches a pinned or hidden row, ignoring case and surrounding spaces.
4. For profile, also skips a sentence that already exists on another source.
5. Inserts the rest and records the Dream time.

Pinned rows stay, and hidden rows stay so the same extraction does not come back.

## When you edit an entry or a chat

Editing does not change memories right away. Saving marks the entry or chat for the next Dream, which extracts its memories again under the rules above. [Dream](../dream.md#what-counts-as-changed) explains what counts as a change.

## When you delete a journal entry or a chat

Deleting an entry or a chat also deletes every memory Dream wrote from it, including rows you pinned or hid. It deletes the source’s mentions too, and each topic Dream made that no other source mentions. That happens when the undo toast closes.

Rows you added yourself on the Memories screen stay, and so does a topic you pinned, hid, or made. A Dream item that started before the delete does not write those rows back.

The Journal entries and Conversations actions in Settings > Data do the same for every entry or every chat, as [Chat storage](storage.md#deleting-data) explains.

## Deleting all memories

Settings > Data > Memories deletes every memory, including rows you added and hidden rows. It deletes every topic, other name, and mention too, pinned or hidden ones included. It also clears Dream times, so the next Dream can learn again from the entries and chats that remain.

The memory count in Settings > Data counts topics that are not hidden. Topic ids are not reused after this, so an id Chat has seen never names a new topic.

## Bridge commands

These commands exist only in memory builds. While Sage is locked, they answer “Sage is locked.”

- `memory.list`: returns `{ profile, facts, events }` without hidden rows or embeddings. Each event includes `sourceTitle` when it came from an entry or chat.
- `memory.search`: finds profile sentences, topic subjects and sentences, and event text that contain the query. It leaves out hidden rows, returns newest first, and stops at 25 hits.
- `memory.save`: writes one row. A fact or event is embedded on the embeddings worker queue first, then saved on the event loop thread, while a profile row skips Ollama.
- `memory.delete`: hides a Dream row or deletes a row you added

The agent server’s memory routes are read-only and leave out hidden rows. A build with memory off rejects them.
