# Memories

This page explains the optional memory feature: the three kinds of memory, how Dream writes them, how Chat reads them, and how your edits stay after Dream. It also covers the topics, mentions, lines, and notes that Dream records, which the Memories screen shows. The code is the memory section of `src/journal.zig`, plus `src/dream.zig`, `src/topics.zig`, `agent/agent/memory/`, and `frontend/src/components/memories-screen.tsx`.

A memory build keeps profile facts about you, topic facts about people and subjects, and dated events. Dream writes them from journal entries and chats. Chat can recall them when it answers. The Memories screen shows topic pages and About you instead, as [The Memories screen](#the-memories-screen) explains.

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

In a memory build, Dream also records topics. A topic is a person, a place, a pet, or a project that your entries and chats name. The Topics tab lists them, and Chat does not read them yet. Bridge commands and two agent-server routes return them, as [Bridge commands](#bridge-commands) lists.

Each topic has a name, a kind, and other names the text gave it, such as a nickname. Dream makes a topic with the origin `dream`. A topic can be pinned or hidden, and a hidden topic is never made again.

A mention says that one entry or chat names one topic, and on which day. The day is the entry’s date, or the local day of the chat’s newest User message. [Dream](../dream.md#reading-names) explains how it finds names and matches them to topics.

- **Replaced each time**: Dream replaces a source’s mentions whenever it reads the source.
- **Deleted when nothing mentions them**: a topic Dream made that no source mentions is deleted with its other names, lines, and note. A pinned or hidden topic, and one you made, stays. So does a topic with a note, or with a line you pinned, wrote, or hid.
- **Ids are never reused**: Chat will name a topic by its id. `topic_id_counter` holds the highest id given out.
- **Encrypted**: with encryption on, a topic’s name and each other name are ciphertext. [Encryption at rest](../security/encryption.md#what-stays-readable) lists what stays readable.
- **Matched in memory**: to match a name, Dream keeps every topic’s name and other names decrypted in memory. Sage drops them when it locks, when a topic changes, and when you delete data.

## Topic pages and About you

A topic has a page when it is not hidden and at least 3 sources mention it, or when you pinned it. About you is a page of its own, with no topic. A page holds lines, which are short sentences, and your note.

- **Lines**: Dream lists them from one source’s excerpt at a time, and code checks them. [Dream](../dream.md#writing-lines) explains the steps and [What the checks drop](../dream.md#what-the-checks-drop) lists them.
- **Support**: each line keeps the sources that say it. Each one has the day it was written, which code sets from the entry’s date or the chat message’s day, and the words the model copied from it. A source supports a line once.
- **Merging**: a new line that is close in meaning to a line the page has, or that has the same words, adds its source as support to that line instead of making a new one. The model never sees a line the page already has, and Dream never rewrites a line. [Merging lines](../dream.md#merging-lines) says how close.
- **Your note**: one block of text per page. Dream never changes it, and a note keeps its topic when no source mentions it any more.
- **Dates**: a line shows the newest day a source wrote it. “I live in Boston” from 2024 and “we moved to Austin” from 2026 both stay, and the days say which is newer.

About you shows a Dream line only when 2 or more sources say it. Lines you wrote and lines you pinned show whatever their support is.

### The text of a page

Code builds a page’s text from its lines and note, with no model. It takes the 12 lines with the newest day and the 4 lines that the most sources say, each once, newest first, and a hidden line never shows. Each line reads like this:

```
written 2026-03-10, from 3 sources: Priya is moving to Austin in June.
```

A line you wrote reads `written 2026-03-10, by you:` instead. After the lines, a blank line and `Your notes:` introduce the note. This text is what `GET /memory/about` and `POST /memory/topics/search` return, and what `memory.topic` shows as `pageText`.

## How Chat uses memories

A memory build reads memories in three ways, and leaves out hidden rows:

- When a session starts, Chat adds up to 50 profile sentences to the system prompt, newest first.
- When you send a message, Chat searches facts and events by meaning and adds the top five of each to the turn. A message of fewer than 6 words is searched together with your message before it. A fact or event that scores under 0.52 is left out.
- The agent can call `facts__search_memories` to search facts and events together. Each hit names its source as `entry-12`, `chat-12`, or `you`. The agent can read an entry source with `get_journal_entry` and a chat source with `get_chat`.

## The Memories screen

In a memory build, the Memories row in the sidebar’s Chat tab, under New chat and Search, opens the Memories screen. While it is open, the Chat tab stays current and the Memories row is highlighted.

The screen has two tabs, **About you** and **Topics**. They show the pages in [Topic pages and About you](#topic-pages-and-about-you). Facts and events have no tab now. Dream still writes them and Chat still searches them, until a later change replaces them.

Its addresses are:

- `#/memories` and `#/memories/about`: About you
- `#/memories/topics`: Topics
- `#/memories/topics/<id>`: Topics, with that topic’s pane open

`#/memories/facts` and `#/memories/profile` open About you, and `#/memories/events` opens Topics. Any other address under `#/memories` opens a new chat.

### About you

The tab opens with “What Sage knows about you. Chat uses a line once two entries or chats say it, or once you add or edit it.” Under it is the page, as [A page](#a-page) describes. The page lists every line, including a line only one source says, which the page text leaves out.

### Topics

The list shows each topic that has a page, newest mention first. A row has the name, the kind and “12 mentions”, when it was last mentioned, such as “Mentioned 3 days ago”, and the first line of its page. A click opens the topic’s pane beside the list.

Two closed sections sit under the list:

- **Mentioned less often**: topics with no page yet. **Keep a page** on a row pins the topic.
- **Hidden**: topics you hid. **Show** brings one back.

**Add a topic**, at the top of the Topics tab, asks for a name and a kind: person, place, pet, or project. The topic is yours and pinned, so it has a page at once, and its pane opens. When the list is cut short, a line under it says so.

### The topic pane

The pane has the name, the kind, how many sources mention the topic, when it was last mentioned, and its other names. Below that is the page. The close button, or Back, closes it.

- **Pin** keeps a page when fewer than 3 sources mention the topic. **Unpin** lets the mentions decide again.
- **Rename** asks for a new name. The old name is gone unless you keep it under Other names.
- **Other names** takes one name on each line, up to 12.
- **Merge with…** asks which visible topic to fold in. A second step names both topics and what moves, before anything changes. The topic you pick folds into the one that is open.
- **Hide topic** hides a topic Dream made, so the next Dream does not make it again. **Delete topic** deletes a topic you made. Each asks first.

A name or other name that another topic already has fails with “Another topic already uses that name.” A hidden topic keeps its name.

### A page

A page has these parts, in this order:

- **Lines**, newest first. A line shows its text, the newest day a source said it, such as “Said March 10, 2026”, and how many sources say it. A line you wrote says “You wrote this”, and a Dream line you changed says “Edited by you”.
- **From links**, under each line. Each source is a link to the entry or chat, with the words Dream copied under it. A line with more than two sources shows two, and **Show all** shows the rest.
- **Add a line**, a field and **Add line**. The line is yours and pinned. When a page has too many lines to send at once, a line above the field says it is cut short, and the oldest lines are left out.
- **Hidden lines**, a closed section with **Show** on each line. It appears when the page has a hidden line.
- **Your notes**, a text box and **Save notes**. Dream never changes it. An empty note deletes it.

On each line, **Edit** changes the words and pins the line. **Hide** keeps a Dream line from coming back. A line you wrote shows **Delete** instead, and asks first.

### While you work

- A save turns the controls off until it finishes.
- The screen reads again after each save, and when Dream finishes.
- Text you typed and did not save stops ⌘N, so leaving does not drop it.
- When Sage locks, the screen goes away with the rest of the app. It reads again after you unlock.
- When a pane opens, focus moves to its title. When it closes, focus goes back to the topic’s row.
- A topic that is gone, such as one Dream made that no source names any more, closes its pane. Its address is replaced, so Back does not return to it.

## Adding and editing memories

You add and edit lines on a page, and the topics themselves. The screen no longer adds or edits facts and events.

Rows you add or edit are treated differently from rows Dream wrote:

- A line or topic you add is marked as yours and pinned, so later Dream runs keep it.
- Editing a Dream line pins it, and the first edit saves Dream’s original wording.
- Hiding a Dream line or topic keeps it, hidden, so the same extraction does not come back.
- Hiding a line you wrote deletes it, and so does deleting a topic you made.

A line you add has no vector, so a new Dream line matches it by its words alone. None of this needs Ollama, so a save on the screen never fails with “Local AI is not running.”

## How your edits stay after Dream

When Dream runs again on an entry or chat, it:

1. Collects the current and original wording of that source’s pinned and hidden rows.
2. Deletes the source’s unpinned rows.
3. Skips any extraction whose wording matches a pinned or hidden row, ignoring case and surrounding spaces.
4. For profile, also skips a sentence that already exists on another source.
5. Inserts the rest and records the Dream time.

Pinned rows stay, and hidden rows stay so the same extraction does not come back.

### Lines and notes

An edit to a page uses `memory.topicSave`, which applies the whole change in one write and raises the topic’s `version`. A Dream job that began before the edit sees the new `version` and drops its lines.

- **Editing a Dream line** pins it and saves Dream’s first wording once. A new line that says what that first wording said adds its source to your line, so your wording stays.
- **Hiding a Dream line** keeps it, hidden. A new line that says what it said is not written.
- **Adding a line** makes a line of yours, pinned.
- **Renaming a topic** changes what Dream finds it by. The old name is gone unless you keep it as another name.
- **Merging two topics** moves one into the other. The other’s mentions, other names, lines, support, and note come along, and its name becomes another name of the first. A plain Dream line that says what a line of the first says gives its support to that line. Both topics’ ids stay used.
- **Deleting a topic** you made deletes it with its lines, support, and note. Deleting one Dream made hides it, so the next Dream does not make it again.

## When you edit an entry or a chat

Editing does not change memories right away. Saving marks the entry or chat for the next Dream, which extracts its memories again under the rules above. [Dream](../dream.md#what-counts-as-changed) explains what counts as a change.

## When you delete a journal entry or a chat

Deleting an entry or a chat also deletes every memory Dream wrote from it, including rows you pinned or hid. It deletes the source’s mentions too, and each topic Dream made that no other source mentions. It deletes the source’s support for lines, and each Dream line that no other source supports, unless you pinned it or hid it. That happens when the undo toast closes.

Rows you added yourself on the Memories screen stay, and so does a topic you pinned, hid, or made. A line you wrote, pinned, or hid stays too, with no support, and so does a note. A Dream item that started before the delete does not write those rows back.

The Journal entries and Conversations actions in Settings > Data do the same for every entry or every chat, as [Chat storage](storage.md#deleting-data) explains.

## Deleting all memories

Settings > Data > Memories deletes every memory, including rows you added and hidden rows. It deletes every topic, other name, mention, line, support row, and note too, pinned or hidden ones included, and the About you page. It also clears Dream times, so the next Dream can learn again from the entries and chats that remain.

The memory count in Settings > Data counts topics that are not hidden, lines that are not hidden, and notes. Topic ids are not reused after this, so an id Chat has seen never names a new topic.

## Bridge commands

These commands exist only in memory builds. While Sage is locked, they answer “Sage is locked.”

- `memory.list`: returns `{ profile, facts, events }` without hidden rows or embeddings. Each event includes `sourceTitle` when it came from an entry or chat.
- `memory.search`: finds profile sentences, topic subjects and sentences, and event text that contain the query. It leaves out hidden rows, returns newest first, and stops at 25 hits.
- `memory.save`: writes one row. A fact or event is embedded on the embeddings worker queue first, then saved on the event loop thread, while a profile row skips Ollama.
- `memory.delete`: hides a Dream row or deletes a row you added
- `memory.topics`: returns `{ topics, truncated }`. Each topic has `id`, `kind`, `name`, `otherNames`, `pinned`, `hidden`, `origin`, `sourceCount`, `lastMentionedOn`, `hasPage`, and `firstLine`, the text of its newest line or null. It includes hidden topics, newest mention first.
- `memory.topic`: takes `{ id }` and returns the topic with its `note`, its `lines`, its `pageText`, and `truncated`. Each line has `id`, `text`, `pinned`, `hidden`, `origin`, `sourceCount`, and its newest 20 `sources`. A source has `type` (`entry` or `chat`), `id`, `saidOn`, `quote`, and `title`. The lines come newest first and stop at 300, or sooner when the answer would not fit in 1 MiB, and `truncated` is then true. Id 0 is About you, with no kind.
- `memory.topicSave`: takes `{ id?, name?, kind?, otherNames?, pinned?, hidden?, note?, lineEdits?, hideLines?, showLines?, addLines? }`, applies it in one write, and returns `{ ok, id }`. With no `id` it makes a topic of yours from `name` and `kind`. A name that another topic has fails with `NameTaken`.
- `memory.topicMerge`: takes `{ into, from }`, folds `from` into `into`, deletes `from`, and returns `{ ok, id }`.
- `memory.topicDelete`: takes `{ id }`, deletes a topic you made or hides one Dream made, and returns `{ ok, deleted }`.

The agent server’s memory routes are read-only and leave out hidden rows. A build with memory off rejects them. `GET /memory/about` returns the text of the About you page, and `POST /memory/topics/search` returns the pages of the topics a query names or is close to. [Local agent server](../security/agent-server.md#routes) describes both.
