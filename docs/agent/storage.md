# Chat storage

This page explains how chats are stored in Sage’s SQLite file: when the Chat screen saves, how a saved conversation resumes, and how chat search indexes messages. It also covers export and the Settings > Data actions that delete journal and chat data. The code is the chat section of `src/journal.zig` and the `chat.*` and `data.*` handlers in `src/main.zig`.

## The tables

Chat uses these tables:

- `chat_conversation`: one row per conversation
- `chat_event`: one row per event
- `chat_embedding`, `chat_index_state`, and `chat_index_skip`: [the message index](#the-message-index)
- `chat_summary`: Dream’s summary of each chat
- `chat_id_counter`: the highest chat id given out
- `chat_event_convert`: where a conversion writes a chat’s events before it swaps them in, as [Chats saved before eve 1.0](#chats-saved-before-eve-10) explains
- `chat_session_end`: the eve sessions that the agent has not ended yet, of deleted chats and of chats that moved to a new session, as [eve’s session files](#eves-session-files) explains

`src/schema/` holds the migrations that made them, from `0006_chat.sql` on.

Each conversation row has:

- `id`: the conversation id. Saved tool output and the model’s own history name chats by it (`chat-12`), so Sage never gives an id to a second chat.
- `title`: encrypted when encryption is on. The frontend sets it from the first message, Dream may replace it, and `chat.rename` changes it.
- `title_locked`: `1` after a rename, otherwise `0`. Dream writes a title only when this is `0`.
- `eve_session_id`: the eve session to resume, readable on purpose
- `stream_index`: how far the event stream has been read
- `model`: the last chat model used. Older rows have it empty until a later save writes it.
- `thinking`: the last Thinking switch, `1` for on and `0` for off. It is missing on conversations from before this column.
- `context_length`: the context length chosen before the first message. A later save fills in a missing value once and then leaves it.
- `events`: unused. It held the transcript before `0007`, and Sage leaves it empty, as [Older conversations](#older-conversations) explains.
- `created_at` and `updated_at`: readable timestamps. The sidebar sorts by `updated_at`, which changes only when the transcript changes.
- `event_format`: the eve stream version of the chat’s events. `26` marks a chat saved before eve 1.0 that Chat has not converted yet, and `27` every other chat.
- `unstamped_until`: the last moment an event with no `saved_at` could have been saved. `0020` sets it to the chat’s `updated_at` when the chat has such events, or to the earliest `saved_at` if a later save has already moved `updated_at`. It stays empty for a chat with none.

`chat_id_counter` holds the highest chat id given out, and a new chat takes the next one. Deleting a chat, or all of them, does not lower it.

Reopening a chat, renaming it, a Dream title, and saving only the session or the model all leave `updated_at` alone.

Each event row has:

- `conversation_id` and `seq`: the conversation and the event’s position in the transcript
- `event`: the eve stream event, encrypted per row. Since eve 1.0 it is a stream version 27 event, with its place in eve’s stream in `meta.position`.
- `saved_at`: when a save added the event. Events from before `0019` have none, so a search by time places them between the chat’s `created_at` and `unstamped_until`.

One event can be at most 128 KiB. Encryption makes a stored event about a third larger, and the store cannot return a row over 256 KiB. So a save with a larger event fails instead of storing a row that reads cannot return.

## When Chat saves

The Chat screen saves at these points, never in the middle of a stream:

1. When you send the first message of a new chat, the screen saves the chat with its title and no events. The title is that message, cut to 60 characters. The screen first checks that Chat’s server is there, so a message that cannot go out saves no chat.
2. `onSessionChange` saves a new eve session id, at stream index 0, before any of its events. eve moves the cursor on every line it stores, so a cursor move alone saves nothing. Until that id is saved, opening another chat waits, as [While a message is on its way](frontend.md#while-a-message-is-on-its-way) explains.
3. `onFinish` saves the events added since the last successful save, with the stream index, when a turn completes.
4. When a reopened chat has resumed and the session is idle, the screen saves any events the resume brought in. eve calls `onFinish` only for a turn it sees finish. So a reply that finished while the chat was closed, or after the app quit, is saved here.
5. After a save that adds events, the screen calls `embeddings.generate` with the chat’s id until Sage has indexed every new message for `search_chats`. It does not wait, so the next save is not held up. [The message index](#the-message-index) covers what happens when that fails.

Later saves leave the title alone. [Dream](../dream.md) may replace it with a generated title unless you renamed the chat. The chat list reloads when Dream finishes.

The same callbacks run when a reopened conversation resumes. The screen skips the write when the title, session, stream index, and events match what is stored. So opening a row does not move it to the top of the list.

Saves run one after another through a promise chain, so a save never overtakes the one before it.

Each reply’s finished text, its `content.completed` value, is saved as Chat shows it, without the draft before a stray `</think>`. The streamed deltas are saved as they came, so the `.json` export still holds the draft. [Streaming a turn](frontend.md#streaming-a-turn) explains the draft.

## The save protocol

Bridge messages have a size limit, so new events travel in 32 KiB chunks:

1. The frontend compares the events it wants to save with the last successful save, and keeps the length of the shared start as `baseSeq`.
2. It sends only the events after that point, as a JSON array, in chunks that never split a UTF-8 character.
3. Each `chat.save` call carries one chunk, its byte offset, `baseSeq`, a `done` flag, the model, the Thinking setting, and the context length.
4. The core adds each chunk to a buffer in memory and checks that the offsets arrive in order.
5. When `done` arrives, the core deletes stored rows with `seq >= baseSeq` and inserts the new events.

Most turns fit in one call. A later turn can insert stream events before a human-in-the-loop answer saved at the end of the last turn, and deleting from `baseSeq` keeps that rewrite correct.

The other fields in the payload follow these rules:

- The title is used only when the call creates the conversation, so a rename or a Dream title is never overwritten.
- The context length is stored when the row is created. A later save writes it only if the stored value is missing.
- A save for a conversation that no longer exists returns `NotFound`.

A save with `convert: true` replaces every event of a chat with the same transcript in eve 1.0’s format. It needs `baseSeq` 0 and a chat whose `event_format` is 26, takes no title, and changes no other column, as [Chats saved before eve 1.0](#chats-saved-before-eve-10) explains.

The core keeps one chunked save at a time, so `bridge.ts` sends each save after the one before it ends. A reply’s save and a conversion never mix chunks.

A lock drops a save that has not finished and zeroes its chunks, as [When Sage locks](../security/lock.md#when-sage-locks) explains.

## Opening a conversation

`chat.get` reads by event position, not by bytes:

1. The frontend calls `chat.get` with `offset` set to the next `seq`.
2. The core returns a JSON array of events, plus `nextSeq` and `done`. One page holds at most 32 events, and stops at about 512 KiB of them.
3. The frontend joins pages until `done` is true.

Each row is small, so the core does not slice columns or keep a decrypted copy of the transcript.

## Resuming a conversation

Opening a chat reads its events with `chat.get` and remounts `ChatTurn` with them. A chat saved before eve 1.0 is converted first. A saved chat can hold several eve sessions, and eve resumes only the last one:

- **History**: the sessions before the last one. Chat draws them with eve’s `conversationOf`, as they were saved. Each message id names its session, such as `history-0:turn_0:assistant`, because eve’s ids repeat from one session to the next.
- **The live session**: the last session, when the row has a session id. Its events become `initialEvents` on the `useEveAgent` hook, and its session id and stream index become `initialSession`, so the next message continues where the last one ended.

A row with no session id is all history, and the next message starts a new session. A row whose stream index is 0 is all history too, because its session id was saved before any of its events. `frontend/src/lib/chat/chat-log.ts` splits the log.

eve never saves `clientContext` in the session. So while a pane shows history, every message it sends carries the history’s transcript.

The model, Thinking, and context length columns set the picker. [The model picker](frontend.md#the-model-picker) covers what it uses when an older row is missing a column.

## Recovering a session that ended

An eve session can end for good, for example after a model call error or an eve upgrade that cannot replay it. Turning encryption on or off ends every session, because it deletes [eve’s session files](#eves-session-files). eve then refuses the session at one of these points:

- A reopened conversation resumes it.
- You send a message.
- An open conversation that is doing nothing reconnects. eve keeps its stream open between messages.

The refusal is one of these:

- `409 session_not_active`: the session ended.
- `409 session_stranded`: an older eve version built it.
- `410 session_expired`: eve deleted its history after the session ended.
- `404 Session not found.`: the workflow files are gone. In `make dev`, it means that `eve dev` stopped, and its sessions with it.

eve’s client would retry the `404` for about 38 seconds, and Chat takes no message while it resumes. The Chat server on this Mac saves a session before it answers with its id, so a missing one is gone for good. So `frontend/src/lib/chat/gone-session.ts` turns the answer into `410 session_expired`, and Chat recovers at once.

Chat recovers once per open conversation:

1. Chat clears the stored session id.
2. It remounts without resuming. If your last message has no answer yet, it sends it again.
3. Each message in the new session includes the saved transcript as eve `clientContext`, up to 12 KiB of it, so the model can read the earlier conversation.

A message that Chat is about to send again stays out of the message box. It goes back in the box, with the error above it, if Chat can’t save the change in step 1 or the new session doesn’t take the message.

eve runs a session only on the exact version that started it, so every eve upgrade ends every saved session at once. It comes with a migration that queues each stored session id in `chat_session_end` and then clears it, as `0030` did. Reopened conversations then start fresh with no message about an expired session, and packaged Chat clears what the old sessions kept.

If the new session ends too, Chat does not recover again. It shows “Could not send the message.” and refuses every message until you open another chat and come back.

A message has its answer once eve settles it with a `delivery.settled` event. That happens when the reply finishes or you stop it. eve settles a message whose reply failed too, but it reports the error first, so Chat still counts that message as unanswered.

Other errors follow the same rule: only a message with no answer goes back in the message box. From then on it is a draft: a later error does not send it, or write it over what you typed since.

The saved log then holds two sessions, each from its `session.started`. Chat draws the earlier one as history above the new one, as [Resuming a conversation](#resuming-a-conversation) explains.

The transcript sent as context is eve’s `transcriptOf` for each saved session: what you sent and Sage’s replies. It leaves out thinking, tool calls, the text before a tool call, and the draft before a stray `</think>`.

A transcript over 12 KiB keeps its newest messages, and a line in front says that earlier ones were left out. The newest message always stays whole, even when it is longer than that on its own. `frontend/src/lib/chat/session-recovery.ts` has the details.

## Searching transcripts

`chat.search` looks through conversation titles and the User and Sage text of each chat:

- **What you sent**: the first text part of a `delivery.consumed` event
- **Sage’s text**: each `content.completed` event with `kind` `text`, for both the reply and the text before a tool call

In a chat not converted yet, the same text is in `message.received` and `message.completed`. Search skips reasoning, tool payloads, streaming deltas, and empty messages. Hits are newest first, with at most 3 message hits per conversation and 25 overall.

Each message hit includes the conversation id and the event `seq`, so the Chat screen can open the transcript and scroll to the matching message.

## The message index

Chat’s `search_chats` tool ranks User and Sage messages by meaning and by words, in every build. Each message with text has one row in `chat_embedding`:

- `chunk_index`: the message’s event `seq`
- `chunk_text`: the message text, cut at 8,000 bytes and encrypted with the label `chat_embedding:<conversation_id>:<seq>`
- `embedding` and `model`: the vector and the embedding model that made it

A message is cut, never split, so a long message still has one row, keyed by its `seq`. The search by words reads `chunk_text`. So it does not find a word past the cut, or a message that has no row yet.

Sage embeds each message as a document, with the prefix its model expects, as [Dream](../dream.md#embedding-prefixes) explains. Migration `0027_embed_prefixes.sql` cleared every row and every chat’s index state once, so each chat is indexed again.

The row does not say whether the user or Sage sent the message. Search reads that from the message’s own event, and only for the hits it keeps.

`chat_index_state` records when each chat’s index last caught up. A chat needs indexing when it has events, isn’t marked in `chat_index_skip`, and its `indexed_at` is missing or older than its `updated_at`.

Messages get their rows at three points:

1. **After a reply**: when a turn finishes and its events save, the Chat screen calls `embeddings.generate` with the chat’s id. Sage embeds the messages that have no row, up to 32 at a time, and answers `more` until none are left.
2. **When Sage loads your entries**: the same pass that embeds stale entries also indexes chats that need it, such as one saved while Ollama was down. Entries go first, and the pass does not wait for the chats.
3. **During Dream**: Dream indexes up to 1,024 messages of each chat that needs it, in every build.

The pass that runs when Sage loads your entries follows these rules:

- It lists at most 4,096 chats, and the rest wait for the next pass or Dream.
- If Ollama is down, it tries again every 15 seconds.
- A delete in Settings > Data can cut off a chat’s batch. That chat is tried again right away, 3 tries in all.
- A chat that fails for another reason, such as one deleted during the pass, is skipped without a retry.

Rows are only removed from the end of a chat or all at once, so every message after the newest row is new. When a save replaces events from `baseSeq` on, it deletes their rows in the same write. A chat saved while its messages were being embedded drops that batch, and the next pass reads the new transcript.

`get_chat` counts the messages on each side of what it shows.

Only the encrypted event says who wrote it. So Sage takes the messages the index has caught up with from `chunk_index`, which is readable. It decrypts only the events after the newest row, then reads only the events it shows, 5 at most.

## What is encrypted

When encryption is on, titles and events are encrypted:

- Titles use the label `chat_conversation:title`.
- Each event uses `chat_event:<conversation_id>:<seq>`, so an encrypted row cannot be moved to another conversation or position.

Session ids, timestamps, `seq`, the model name, the Thinking setting, and the context length stay readable. That lets the chat list and resume work without decrypting every row. Each event’s `saved_at` stays readable too, and so does a chat’s `unstamped_until`, so a chat search by time can filter rows before it decrypts any.

[Encryption at rest](../security/encryption.md) covers the passes that encrypt and decrypt these rows.

## Exporting conversations

File > Export and Settings > Data > Export data write a `sage-export-YYYYMMDD` folder inside a folder you pick, with two subfolders:

- `journal/`: one Markdown file per entry
- `conversations/`: two files per conversation, named `<title>-<date>-<id>`

The `.md` file is a transcript with `**User:**` and `**Assistant:**` turns, without tool calls or attachments. The `.json` file is the full record: the conversation fields, then every saved event in order. Both files are plaintext, even when encryption is on.

The core reads 32 events at a time and writes both files as it goes, so a long chat never sits in memory whole. Exporting again on the same day rewrites the same folder and leaves other files in it alone. Conversations from before `0007` export without events.

## Chats saved before eve 1.0

eve 1.0 reads only stream version 27 events, and older chats hold version 26. Migration `0024` marks every chat that has events with `event_format` 26, and Chat converts each one once with eve’s own converter:

1. When ChatProvider has loaded the chat list, it reads the ids in `chat.list`’s `unconverted` list.
2. For each chat, one at a time, it reads the events with `chat.get` and converts them, one eve session at a time.
3. It sends them back with a `chat.save` that sets `convert: true`.

Opening a chat that is still waiting converts it first.

A chat that fails keeps its events and tries again at the next launch or opening. Until then it opens converted in memory only, so you can read it but not reply. `frontend/src/lib/chat/legacy-events.ts` and `convert-stored-chats.ts` hold the code.

Conversion gives a chat new event numbers, which `search_chats` and `get_chat` use. So Chat takes no message while the pass at launch runs. A search hit you open later still finds its message by its text.

While the pass has chats left, the message box is off and says “Sage is updating chats from an older version… chat pauses until it finishes.” What you had typed stays in the box.

Before eve converts a session, Chat repairs shapes eve would draw badly, such as a turn with no saved end, which ends as stopped. When eve cannot convert a session, or its result loses messages, Chat keeps what you and Sage said and converts that instead, without that session’s tool calls and thinking.

The conversion save writes the new rows to `chat_event_convert`, then swaps them in with one last write. That write:

- Replaces the chat’s events and sets `event_format` to 27
- Keeps `updated_at`, so the chat keeps its place in the list and Dream does not read it again
- Sets each row’s `saved_at` from the time eve recorded on the event, `meta.at`
- Deletes the chat’s message index rows, because the event numbers change, and queues the chat to be indexed again

A conversion that stops partway leaves the chat as it was, and Sage clears leftover rows in `chat_event_convert` at launch. The core refuses a second conversion with `ChatConverted`, which Chat treats as done. Until a chat is converted, the core reads both formats, so search, Dream, `get_chat`, and export work on it.

## Older conversations

`0007` only created `chat_event`, and Sage does not read or convert the old `events` column. A conversation saved before `0007` opens empty in Chat. Search, Dream, the encryption passes, and export all skip it.

## eve’s session files

eve keeps its own copy of each session outside Sage’s SQLite file:

- **`make dev`**: in the memory of `eve dev`, until it stops. Earlier eve releases kept a plaintext `world.db` under `agent/.eve/.workflow-data/`, which `make reset-dev` deletes.
- **Packaged app**: in one SQLite file of Workflow’s local store, `world.db`, under `.eve/.workflow-data` in `~/Library/Application Support/com.wasimxyz.sage/eve/` (`com.wasimxyz.sage-local` in Sage Local), encrypted when journal encryption is on

[Encryption at rest](../security/encryption.md#chat-workflow-files) covers how that file is encrypted. The SQLite rows in Sage’s own file are the record Sage encrypts and shows in the Chat screen.

The agent sets `experimental.workflow.retention` to `0`. When a session ends, the store deletes its run’s inputs, outputs, events, and stream. It keeps a record of the run: its id, times, status, step names, model, token counts, and its title.

Every session’s title is “Sage chat”, set in `agent/agent/channels/eve.ts`, so the record holds nothing you wrote. A session ends when you delete its chat, or after 30 idle days.

A refused session is not always an ended one, because a session from an older eve version keeps its data until something ends it. So in a packaged app, a save that moves a chat off its session adds the old id to `chat_session_end` in the same write. The agent then ends it as it does for a deleted chat.

When eve compacts a long session, it moves the session to a new run. The session’s stream stays with its first run, which keeps running until the session ends. So nothing is deleted while the chat can still resume, and ending the session deletes both runs’ data.

Deleting a chat also ends its eve session, found by its `eve_session_id`. Sage does this when the undo toast closes, not when you choose Delete:

1. In a packaged app, the same write that deletes the chat adds the session id to `chat_session_end`.
2. Sage deletes the session’s files from eve releases before 1.0, which kept a folder of files per session.
3. A worker asks the agent to cancel the current turn, then to end the session. Each request can wait up to a second, so the window never waits on them.
4. The id leaves `chat_session_end` once the agent answers that it ended the session, or that the session is already gone (`404`, `409`, or `410`).

These rules keep the delete safe:

- **The agent is down or refuses**: the id stays, and the chat is deleted anyway. Sage tries again after the next delete, or on Chat’s next health check at least 10 seconds after the last try. This can happen right after unlock, when a delete held over a lock runs before the agent listens.
- **The files are already gone**: the delete still succeeds.
- **The id is not a workflow run id** (`wrun_…`): Sage ignores it, so a stored value cannot reach outside the workflow folder.

`make dev` starts the agent on its own, so Sage does not end a session there when you delete its chat.

On launch, a worker deletes the session files in `.eve/.workflow-data` that no saved chat points to and that are more than an hour old. Since eve 1.0, the only such files are the ones earlier releases left. `src/eve_sidecar.zig` lists every kind of file it removes.

These rules decide what goes:

- The update to eve 1.0 forgot every chat’s session id, so no chat points to an old session file. The worker deletes them all, for the chats you kept too. Those chats stay in `app.db`, and nothing reads the files.
- While a chat still waits to be [converted](#chats-saved-before-eve-10), Sage deletes none of them. A launch after the conversion does.
- If one of the session folders is a symlink, Sage deletes none of them.
- Locking Sage stops the worker, and the next launch goes on where it stopped. A session with a folder that Sage could not delete waits for the next launch too.

## Waiting deletes

An entry or a chat you delete waits 5 seconds for Undo. The page keeps each waiting delete in local storage, so one that could not run before Sage quit runs after the next unlock. `frontend/src/lib/pending-deletes.ts` does this.

The web view keeps local storage per app id, but `SAGE_DATA_DIR` can open any journal with the same app, and every journal numbers its entries and chats from 1. So each journal has a list of its own, under `sage-pending-deletes:v2:` and the journal’s id:

- Each journal has a random id, in `app_setting` under `journal.id`. Sage makes it the first time it opens the journal, and Delete all data keeps it. A journal that is made again has another one, and a copy or a restored backup keeps the one it had.
- `lock.status` sends the page `journalId`, a hash of that random id and the real path of the journal’s folder. The folder tells a copy from the journal it was made from.
- The page reads only the open journal’s list. The other lists stay until their own journals open again, however long that takes.

Sage doesn’t run a delete when it can’t tell which journal it came from. The row then stays in the journal:

- Versions up to 0.6.7 kept the list under `sage-pending-deletes:v1` with no journal id. Sage removes that list without running it.
- If you move a journal to another folder, it gets a new `journalId` and an empty list. Move it back, and the old list matches again.
- If Sage can’t read or save the random id, `journalId` is empty. Undo still works, but no delete is saved or run at launch until Sage can read the id again.

So a delete that was skipped can still run later, at an unlock and with no Undo. Entry and chat ids are never reused, so it only ever deletes the row you once deleted.

Deleting all journal entries forgets the open journal’s waiting deletes. Delete all data clears local storage, so it forgets the lists of every journal. The other actions in Settings > Data forget none.

## Deleting data

Settings > Data counts journal entries, conversations, index rows, and visible memories. The Memories row shows only in a memory build. These count as memories:

- Topics and lines that are not hidden
- Notes
- Each old fact or event that is not hidden and has not moved yet

Every action but Delete all data stays off until the counts load, and while its count is zero. Every action asks you to type `delete` in lowercase.

| Action | Command | Deletes | Keeps |
| --- | --- | --- | --- |
| Journal entries | `data.deleteEntries` | Every entry with its embeddings, summary, and Dream time, and what Dream wrote from it | All conversations, and the memories you made or kept |
| Conversations | `data.deleteConversations` | Every conversation with its transcript, embeddings, summary, and Dream time, and what Dream wrote from it | Journal entries, and the memories you made or kept |
| Embeddings | `data.deleteEmbeddings` | `entry_embedding`, `entry_summary`, `chat_embedding`, `chat_summary`, and `chat_index_state` | Entries, conversations, memories, and memory embeddings |
| Memories | `data.deleteMemories` | Every topic with its other names, mentions, lines, support, and notes, and About you, including rows you added and hidden rows, plus Dream times, and any old fact or event that has not moved into your notes yet | Entries and conversations |
| Delete all data | `data.deleteAll` | Every entry, conversation, embedding, summary, memory, topic, line, and note | Your Chat instructions, and everything in `app_setting`, such as the lock password, Touch ID, encryption settings, and the models and new-chat defaults picked in Settings |

For the first two actions, what Dream wrote from the entries or the conversations is:

- The topic mentions and the support for lines
- Each Dream line that no source supports any more, unless you pinned or hid it
- Each Dream topic that nothing mentions any more, unless you pinned or hid it, or it has a note or a line that stays
- Any old fact or event from them that has not moved yet, pinned and hidden ones included

The memories you made or kept are the topics you pinned, hid, or made, the lines you wrote, pinned, or hid, your notes, and old facts and events you added.

After the Embeddings wipe, Sage embeds entries and indexes chat messages again, and the next Dream rebuilds summaries. The confirmation closes once the entries are embedded, and the chats are indexed in the background after them.

That wipe keeps Dream times, so Dream does not read the names and lines of every source again. If Ollama is down, Sage embeds the entries and indexes the chats once Ollama is back.

The Memories count includes visible rows only. If only hidden rows remain, the count is zero and the action stays off.

These tables hold what the actions call memories:

- `topic`: one row per topic
- `topic_alias`: the other names of each topic
- `topic_mention`: which entry or chat names which topic, and on which day
- `topic_line`: the lines. A line with no topic is an About you line.
- `topic_line_source`: the sources that say each line
- `topic_note`: your notes, where topic id 0 is About you
- `semantic_fact` and `episodic_event`: old facts and events that have not moved yet

`topic_mention.lines_at` and `dream_state.about_version` record what Dream has read. [Memories](memories.md#topic-pages-and-about-you) explains what the tables hold.

No action lowers the highest topic id, so an id that Chat has seen never names a new topic. `topic_id_counter` holds it.

`agent_instruction` holds your extra Chat instructions from Settings > Agent, encrypted when encryption is on. No action deletes them.

All five actions refuse while Sage is locked or while a rewrite or file rebuild is running. Each one cancels a running Dream and marks older Dream work as stale, so it cannot write deleted rows back. Each one then rebuilds the SQLite file, and a failed rebuild still reports success because the rows are already gone.

The Conversations and Delete all data actions also remove eve session files and restart Chat. The other actions refresh the open screens in place.

Only Delete all data clears local storage and reloads the window. Local storage holds the [waiting deletes](#waiting-deletes) of every journal, and the text size, which goes back to 100%. The new-chat defaults live in the core, so they stay.

## Bridge commands

While Sage is locked, every command below fails with `Locked`. While a rewrite or file rebuild is running, it fails with `Securing`.

- `data.counts`: the counts Settings > Data shows, as `{ entries, conversations, embeddings, memories }`. `embeddings` counts the rows of `entry_embedding`, `entry_summary`, `chat_embedding`, and `chat_summary`.
- `data.deleteEntries`, `data.deleteConversations`, `data.deleteEmbeddings`, `data.deleteMemories`, and `data.deleteAll`: the actions in [Deleting data](#deleting-data). Each takes no fields and answers `{ ok }`.

[The Chat frontend](frontend.md#bridge-commands) lists the `chat.*` commands, and [The journal](../journal.md#bridge-commands) lists `journal.export`.
