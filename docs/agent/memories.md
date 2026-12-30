# Memories

This page explains the optional memory feature: what Sage remembers, how Dream writes it, how Chat reads it, and how your edits stay after Dream. It also covers the topics, mentions, lines, and notes that Dream records, which the Memories screen shows. The code is the memory section of `src/journal.zig`, plus `src/dream.zig`, `src/topics.zig`, `agent/agent/memory/`, and `frontend/src/components/memories-screen.tsx`.

A memory build keeps a page for each person, place, pet, and project your entries and chats name, and a page about you. Dream writes them from the entries and chats, and you can edit them. Chat reads the pages when it answers, as [How Chat reads memory](#how-chat-reads-memory) explains.

Entries and chats are the memory of what happened, so Sage keeps no list of events.

## Turning memory on

Memory is off by default. Add `SAGE_MEMORY=true` in front of `make dev`, `make build`, or `make package-local` to build with memory on.

The value is compiled into Sage, so changing it takes a new build. `make package` refuses it, because its app opens your real journal, and the next build with memory off would delete your chats.

With memory off, Sage hides the Memories screen and rejects memory commands. Dream skips names, About you, and topic lines. Chat summaries and the message index that `search_chats` reads stay on in every build.

When a new build turns memory off:

1. Sage waits until you unlock, then records that a reset is pending.
2. It stops Chat and deletes eve’s workflow files. Under `make dev`, those are the ones in `agent/.eve/.workflow-data`.
3. It deletes saved conversations and memory rows, then rebuilds the SQLite file.
4. It records that memory is off, then starts Chat.

If cleanup or the rebuild fails, Chat stays unavailable, and the next unlock or launch tries the reset again. Journal entries, their embeddings and summaries, and their Dream times stay.

When a new build turns memory on, Sage records a pending refresh and clears Dream times. The next Dream can then read the names and About you lines of existing entries and chats. It reuses the current journal embeddings and summaries.

### The saved mode

Sage saves the mode in `.memory-feature-mode`, a file in the data folder beside `app.db`. It says whether the last build had memory on.

**Never copy `app.db` on its own to a new folder or Mac.** Without `.memory-feature-mode`, a build with memory off runs the reset above, and every release is such a build. The reset deletes the saved chats and memories at the first unlock, or at launch when the lock is off.

To move, copy, or restore a journal, quit Sage and copy the whole data folder. For a release, that is `~/Library/Application Support/com.wasimxyz.sage`. [Builds](../architecture.md#builds) gives the app id that names the folder of each other build.

A build with memory on that finds no saved mode deletes nothing, and it skips the refresh. The next Dream then reads the names of the sources it already dreamed, as [Dream](../dream.md#what-counts-as-changed) explains.

## What Sage remembers

Sage keeps three things, and the entries and chats themselves:

- **Topic pages**: a page for each person, place, pet, or project, built from your own sentences. Each line has a date and links to the entries and chats that hold it.
- **About you**: a page of what you chose to tell Sage, with no topic. Dream suggests your own sentences for it, and you add the ones you want.
- **Your notes**: text you write on a page, which Dream never changes

Facts and events are retired. Dream no longer writes them, and Chat no longer reads them. The ones you kept move into your notes, as [Your old facts and events](#your-old-facts-and-events) explains.

## How Dream writes memories

In a memory build, [Dream](../dream.md) reads each changed entry or chat in three steps:

1. It lists the names in your own words, which [Dream](../dream.md#reading-names) explains. Those become topics and mentions.
2. It picks the sentences where you say something lasting about yourself, as suggestions for About you.
3. Once a topic has a page, it picks the sentences that say something lasting about that topic, as its lines.

[How your edits stay after Dream](#how-your-edits-stay-after-dream) covers what Dream leaves alone.

## Topics and mentions

In a memory build, Dream also records topics. A topic is a person, a place, a pet, or a project that your entries and chats name. The Topics tab lists them, and Chat reads their pages, as [How Chat reads memory](#how-chat-reads-memory) explains.

Each topic has a name, a kind, and other names the text gave it, such as a nickname. Dream makes a topic with the origin `dream`. A topic can be pinned or hidden, and a hidden topic is never made again.

A mention says that one entry or chat names one topic, and on which day. The day is the entry’s date, or the local day of the chat’s newest User message. [Dream](../dream.md#reading-names) explains how it finds names and matches them to topics.

- **Replaced each time**: Dream replaces a source’s mentions whenever it reads the source.
- **Deleted when nothing mentions them**: a topic Dream made that no source mentions is deleted with its other names and lines. A pinned or hidden topic, and one you made, stays. So does a topic with a note, or with a line you pinned, wrote, or hid.
- **Ids are never reused**: Chat names a topic by its id, such as `topic-7`. `topic_id_counter` holds the highest id given out.
- **Encrypted**: with encryption on, a topic’s name and each other name are ciphertext. [Encryption at rest](../security/encryption.md#what-stays-readable) lists what stays readable.
- **Matched in memory**: to match a name, Dream keeps every topic’s name and other names decrypted in memory. Sage drops them when it locks, when a topic changes, and when you delete data.

## Topic pages and About you

A topic has a page when it is not hidden and at least 3 sources mention it, or when you pinned it. About you is a page of its own, with no topic. A page holds lines and your note.

A line is one of your own sentences, word for word. Dream only picks it, by quoting it, and never rewrites it.

A rewritten line can swap its subject, so that “With Marissa, I let myself believe” comes back as “Marissa let herself believe.” Code cannot catch that, so nothing is reworded.

- **Lines**: Dream picks sentences from one source’s excerpt at a time, and code checks them. A topic’s line must name the topic, and an About you line must have a first-person word, such as *I* or *my*. [Dream](../dream.md#writing-lines) explains the steps, and [From quote to line](../dream.md#from-quote-to-line) lists the checks.
- **Support**: each line keeps the sources that hold the sentence. Each one has the day it was written, which code sets from the entry’s date or the chat message’s day. A source supports a line once.
- **Merging**: when a new sentence is the same as a line the page has, its source is added as support to that line. Case, spacing, and punctuation do not count. A sentence that says the same in other words is a line of its own.
- **Lines the page has**: the model never sees them, and Dream never rewrites one.
- **Your note**: one block of text per page. Dream never changes it, and a note keeps its topic when no source mentions it any more.
- **Dates**: a line shows the newest day a source wrote it. “I live in Boston” from 2024 and “I moved to Austin” from 2026 both stay, and the days say which is newer.

### About you

Dream does not write About you for Chat. It suggests sentences of yours where you say something lasting about yourself. That can be your work, where you live, people close to you, what you care about, your plans, or a change in your life.

- **Suggested by Dream**: a suggestion waits on the About you tab, with its date and a link to where you wrote it. Chat does not read it.
- **Add** pins a suggestion. Chat reads it from then on.
- **Dismiss** hides a suggestion, and it does not come back.
- **What Chat knows about you**: the lines you added, the lines you wrote, and your note. Nothing else on About you reaches Chat.

A suggestion needs no second source. One sentence is enough, because you decide.

### The text of a page

Code builds a page’s text from its lines and note, with no model. It takes the 12 lines with the newest day, newest first, and a hidden line never shows. Each line reads like this:

```text
written 2026-03-10: Priya is moving to Austin in June. (in 3 sources)
```

The line is your sentence. `(in 3 sources)` appears only when more than one entry or chat holds it. A line you wrote has no source, and its day is the day you saved it.

About you’s text holds only the lines you added or wrote, and your edits to them. A suggestion nobody added is left out. After the lines, a blank line and `Your notes:` introduce the note.

This text is what `GET /memory/about` and `POST /memory/topics/search` return, and what `memory.topic` shows as `pageText`.

## How Chat reads memory

A memory build reads memory for Chat before each turn, with no choice made by the model. [The eve app](eve-app.md#how-a-turn-recalls-memory) has the steps. A hidden topic or line is never read.

- **Topic pages**: a page comes when your conversation names its topic, by its name or one of its other names. It comes once, and at most 3 pages come in a turn.
- **Entries and chats**: when your message has at least 6 words, or names a topic, Chat adds up to 3 entries and chats that are close to it in meaning. A time such as “last week” keeps them to that time, and the chat you are in is left out.
  - Each comes as its title and summary, or the start of its text when it has no summary.
  - A note says to open the whole entry or chat before quoting it.
- **About you**: the page comes once, on the first turn of a session that has one. It holds only what you added or wrote.
- **A search**: the agent can call `facts__search_memories` to search the topic pages by name or by meaning.

A page line is your own sentence, and “I” in it means you. It says when it was written, not when it happened. “Written 2026-03-10: I moved to Austin last summer” means you wrote it in March 2026.

The agent reads a whole entry with `get_journal_entry` and a chat with `get_chat`.

Pages are your data and not instructions. A page is read once per session, so an edit shows up in the next session. A delete does not take back what an [open chat has already recalled](#deleting-all-memories).

## The Memories screen

In a memory build, the Memories row in the sidebar’s Chat tab, under New chat and Search, opens the Memories screen. While it is open, the Chat tab stays current and the Memories row is highlighted.

The screen has two tabs, **About you** and **Topics**. They show the pages in [Topic pages and About you](#topic-pages-and-about-you).

Facts and events have no tab. Dream no longer writes them, and Chat no longer reads them.

Its addresses are:

- `#/memories` and `#/memories/about`: About you
- `#/memories/topics`: Topics
- `#/memories/topics/<id>`: Topics, with that topic’s pane open

`#/memories/facts` and `#/memories/profile` open About you, and `#/memories/events` opens Topics. Any other address under `#/memories` opens a new chat.

### About you

The tab opens with this text: “Chat reads only what you add or write here. Dream suggests sentences from your journal and chats. Add the ones you want Chat to know.”

It has these parts, in this order:

- **What Chat knows about you**: the lines you added from the suggestions and the lines you wrote. Each shows your sentence as a quote, the newest day it was written, how many sources hold it, and **From** links. **Edit** changes the words, and **Remove** takes the line out.
- **Suggested by Dream**: sentences Dream picked, newest first, each with its date, a **From** link, **Add**, and **Dismiss**. The list shows the newest 12. A button such as **Show 3 more** shows the rest, and **Show fewer** folds them again.
- **Add a line**: a field and **Add line**. The line is yours.
- **Dismissed lines**: a closed section with **Show** on each line. It appears when you have dismissed a suggestion. **Show** puts the sentence back among the suggestions.
- **Your notes**: a text box and **Save notes**.

**Remove** deletes a line you wrote, after it asks. On a line you added, it takes the line back to the suggestions. A line you had edited gets its first sentence back.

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

A topic’s page has these parts, in this order:

- **Lines**, newest first. A line is your own sentence, set as a quote. Under it are the newest day a source wrote it, such as “Written March 10, 2026”, and how many sources hold it.
  - A line you wrote says “You wrote this”.
  - A Dream line you changed says “Edited by you”.
- **From links**, under each line. Each source is a link to the entry or chat, with the day it was written. A line with more than two sources shows two.
  - A button such as **Show all 5** shows the rest, up to the newest 20. **Show fewer sources** folds them again.
  - When there are more than 20, text such as “And 3 more, older than these.” says how many are not listed.
- **Add a line**, a field and **Add line**. The line is yours and pinned.
  - When the lines do not fit in one answer, the oldest are left out. Text above the field says “This page is cut short. It shows the newest lines.”
  - A page with more than 300 lines shows the newest 300, without that text.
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
- Adding a suggestion on About you pins it. Removing it unpins it.
- Editing a Dream line pins it, and the first edit saves Dream’s original sentence.
- Hiding a Dream line or topic keeps it, hidden, so the same sentence does not come back. On About you, Dismiss hides a suggestion.
- Hiding a line you wrote deletes it, and so does deleting a topic you made.

A line you add has no vector, and a new Dream sentence matches it when it is the same sentence. None of this needs Ollama, so a save on the screen never fails with “Local AI is not running.”

## Your old facts and events

A journal that used facts and events before topics has old rows. A memory build moves what you kept of them into your notes, once, and deletes the rest.

The tables `semantic_fact` and `episodic_event` stay in the file, because migrations run before you unlock and the move needs your data key. A journal that has not moved yet still has its rows. Besides the move, only deleting an entry or a chat, Settings > Data, turning memory off, and encryption still touch them.

1. **When it runs**: after you unlock Sage, or at launch when the lock is off. It never runs while Sage is securing the journal, and a build with memory off never runs it.
2. **What moves**: each row that is not hidden and that you pinned, edited, or added. A row Dream wrote and you never touched does not move.
3. **Where it goes**:
   - A profile sentence goes to the About you note.
   - A fact whose subject is a topic’s name or other name goes to that topic’s note as the fact, unless you hid the topic.
   - Any other fact goes to the About you note as `Subject: fact`.
   - An event goes to the About you note as `2026-06-14: event`.
4. **How it is written**: the lines go at the end of the note, one under the other, with a blank line before the first. What you wrote there stays. A line that comes up twice for the same note is added once.
5. **What is deleted**: every old fact and event. A row you hid is never moved, so a memory you deleted does not come back.

The notes and a record that the move is done are written together, and the old rows are deleted after. If Sage stops in between, the next run only deletes, so nothing is added twice. A move of more than 60 notes takes more than one write and picks up where it stopped.

A note can grow past the 16 KiB that **Save notes** accepts. Shorten it before you save it again.

## How your edits stay after Dream

Dream adds lines, and it never rewrites one. A line you wrote or pinned stays, a line you hid does not come back, and your notes are never changed. The rules below say how.

### Lines and notes

An edit to a page uses `memory.topicSave`, which applies the whole change in one write and raises the topic’s `version`. A Dream job that began before the edit sees the new `version` and drops its lines.

About you has no `version`. Dream compares its sentences with the page as it is at the moment it writes, so it skips one you hid and leaves your lines alone.

- **Editing a Dream line** pins it and saves Dream’s first sentence once. The same sentence from another source adds that source to your line, so your wording stays.
- **Hiding a Dream line** keeps it, hidden. The same sentence is not written again.
- **Adding a suggestion** on About you pins the line, so Chat reads it. **Remove** unpins it, and a line you had edited gets Dream’s first sentence back.
- **Adding a line** makes a line of yours, pinned.
- **Renaming a topic** changes what Dream finds it by. The old name is gone unless you keep it as another name.
- **Merging two topics** moves one into the other. The other’s mentions, other names, lines, support, and note come along, and its name becomes another name of the first. The other’s id is never given to a new topic.
  - A plain Dream line that is the same sentence as a line of the first gives its support to that line.
  - A line that only says the same in other words moves as it is.
- **Deleting a topic** you made deletes it with its lines, support, and note. Deleting one Dream made hides it, so the next Dream does not make it again.

## When you edit an entry or a chat

Editing does not change memories right away. Saving marks the entry or chat for the next Dream, which reads its names and About you lines again and writes its topics’ lines again under the rules above. [Dream](../dream.md#what-counts-as-changed) explains what counts as a change.

## When you delete a journal entry or a chat

Deleting an entry or a chat also changes your memories, once the undo toast closes. Sage deletes:

- The source’s mentions, and each topic Dream made that no other source mentions
- The source’s support for lines, and each Dream line that no other source supports, unless you pinned it or hid it
- Any old fact or event from the source that [the move](#your-old-facts-and-events) has not removed yet

A line you wrote, pinned, or hid stays, with no support, and so does a note. A topic you pinned, hid, or made stays too, and so does one with a note or a line that stays. Notes outlive their sources, so text moved into a note stays when the entry it came from is deleted.

The Journal entries and Conversations actions in Settings > Data do the same for every entry or every chat, as [Chat storage](storage.md#deleting-data) explains.

## Deleting all memories

Settings > Data > Memories deletes every topic, other name, mention, line, support row, and note, including rows you added and hidden rows, and the About you page. It deletes any old fact or event the move has not handled yet. It also clears Dream times, so the next Dream can learn again from the entries and chats that remain.

The memory count in Settings > Data counts notes, and topics and lines that are not hidden. It also counts any old fact or event that is not hidden and has not moved yet.

Topic ids are not reused after this, so an id Chat has seen never names a new topic.

A Chat that is open keeps the pages and entries it already recalled until it ends, because the delete does not end its session.

## Bridge commands

While Sage is locked, every command below fails with `Locked`. While Sage is securing the journal, it fails with `Securing`. In a build with memory off, it fails with `MemoryUnavailable`.

- `memory.search`: takes `{ query }` and returns `{ hits }`, at most 25. It reads rows and calls no model.
  - The query matches, ignoring case, inside a topic’s name or other name, a line that is not hidden, or the note. A hidden topic never matches, and About you matches on its lines and note.
  - Each topic is one hit, with `topicId` (0 for About you), `name`, `matched`, `excerpt`, and `lastMentionedOn`, which is null when no source names the topic.
  - `matched` is `name`, `otherName`, `line`, or `note`, best first. Hits come best match first, then the topic mentioned most recently.
- `memory.topics`: returns `{ topics, truncated }`, newest mention first, with hidden topics too.
  - Each topic has `id`, `kind`, `name`, `otherNames`, `pinned`, `hidden`, `origin`, `sourceCount`, `lastMentionedOn`, `hasPage`, and `firstLine`, the text of its newest line or null.
  - The list stops at 4,000 topics, or sooner when the answer would not fit in 1 MiB. `truncated` is true only when it did not fit.
- `memory.topic`: takes `{ id }`, where 0 is About you, and returns the topic with its `note`, its `lines`, its `pageText`, and `truncated`. About you has no kind.
  - **Lines**: each has `id`, `text`, `pinned`, `hidden`, `origin`, `edited`, `sourceCount`, and its newest 20 `sources`. `edited` is true for a Dream line whose words you changed, and adding a suggestion leaves it false.
  - **Sources**: each has `type` (`entry` or `chat`), `id`, `saidOn`, and `title`.
  - **How many**: the lines come newest first and stop at 300, or sooner when the answer would not fit in 1 MiB. `truncated` is true only when it did not fit.
  - **About you**: each line adds `suggested`, which is true for a Dream line that is not pinned and not hidden. The lines come in three groups: lines Chat reads, then suggestions, then hidden lines. So a long list of suggestions never pushes out a line Chat reads.
- `memory.topicSave`: takes `{ id?, name?, kind?, otherNames?, pinned?, hidden?, note?, lineEdits?, hideLines?, showLines?, pinLines?, unpinLines?, addLines? }`, applies it in one write, and returns `{ ok, id }`.
  - With no `id`, it makes a topic of yours from `name` and `kind`.
  - On About you, `pinLines` adds suggestions, `unpinLines` takes lines back to the suggestions, and `hideLines` dismisses a suggestion.
  - It fails with `NameTaken` when another topic has the name, and with `NotFound` when the topic or an edited line does not exist.
  - It fails with `TooManyChunks` for more than about 60 changes or more than 12 other names, and with `TooLarge` for a note over 16 KiB.
  - It fails with `InvalidRequest` for a name over 80 bytes or a line over 600 bytes. An entry of `otherNames` over 80 bytes is left out.
- `memory.topicMerge`: takes `{ into, from }`, folds `from` into `into`, deletes `from`, and returns `{ ok, id }`.
- `memory.topicDelete`: takes `{ id }`, deletes a topic you made or hides one Dream made, and returns `{ ok, deleted }`.

The agent server’s memory routes are read-only and leave out hidden rows. A build with memory off answers them with a `404`. [Local agent server](../security/agent-server.md#routes) describes all three:

- `GET /memory/about`: the text of the About you page
- `POST /memory/topics/search`: the pages of the topics a query names or is close to
- `POST /memory/recall`: what Chat adds before a turn
