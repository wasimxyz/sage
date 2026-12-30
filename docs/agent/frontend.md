# The Chat frontend

This page explains the React side of Chat: the Chat tab, the open chat, how a turn streams, tool rows, and the model picker. It also covers what Chat shows when the agent or Ollama is down. The code is `frontend/src/components/chat-screen.tsx` and the chat functions in `frontend/src/bridge.ts`.

## The pieces of the screen

These paths are under `frontend/src/components/`:

- **ChatProvider** (`chat-provider.tsx`): the conversation list, the open chat, and the agent health check
- **OllamaProvider** (`ollama-provider.tsx`): whether Ollama is running, and its chat models. Chat, Dream, and Settings > Models share this one check.
- **ModelSettingsProvider** (`model-settings-provider.tsx`): the models picked in Settings and the new-chat defaults, from `settings.models`. Chat and the Settings pages read them here, so a change shows in both at once.
- **ChatDraftProvider** (`chat/chat-draft.tsx`): the text in the message box. It stays while you visit other screens, and New chat, opening a chat, or a lock clears it. Code that only sets it calls `useChatDraftActions()`, so a keystroke does not redraw the conversation.
- **AppSidebar** (`app-sidebar.tsx`) and the chat list (`chat/chat-list.tsx`): the sidebar, and one row per saved chat in its Chat tab
- **ChatRoute** (`chat-route.tsx`) and **ChatLayout** (`chat-layout.tsx`): open Chat and draw its main pane. AppShell mounts ChatRoute the first time Chat shows, and it then stays mounted, hidden, while other screens show.
- **ScreenActive** (`screen-active.tsx`): tells Chat’s parts whether Chat is on screen, so a menu or dialog in Chat closes when Chat hides
- **RenameChatProvider** (`chat/rename-chat-dialog.tsx`): one rename dialog, shared by the sidebar rows and the open chat’s ⋯ menu
- **ChatTurn** (`chat-screen.tsx`): one conversation, connected to the agent through eve’s `useEveAgent` hook
- **ChatDictateButton** and **ChatDictationTail** (`chat/chat-dictation.tsx`): the mic in the message box and the grey words under it

## How Chat loads

Chat’s Markdown, code, math, and diagram rendering is large, so it sits in a file of its own. `chat-layout-loader.ts` holds that load.

Sage opens on Chat, so `frontend/src/main.tsx` starts it at launch, and hovering or focusing the Chat tab starts it too. `showChat` waits for the load before it switches screens, so Chat opens without a spinner.

If Chat cannot load or draw, ChatRoute shows “Could not open Chat” with a Reload button, and the rest of Sage keeps working. A module that fails to load stays failed until the page reloads, so a retry in place cannot work.

## The Chat tab

The Chat tab’s rows are New chat, Search, and, in a memory build, Memories. Search shows ⌘K and New chat shows ⌘N when you hover over the row or focus it.

Under the rows, the chat list groups chats by the day each last changed, under gray headings such as Today or 2 weeks ago. Dream and Settings sit at the bottom, as on the Journal tab. [The journal](../journal.md) covers the sidebar as a whole.

Each row shows the chat’s title. Its date, such as Sun, Sep 27, shows only while you hover over the row or focus it, and [How dates read](../journal.md#how-dates-read) explains the headings. Click a row to open that chat in the main pane.

The open chat’s row is highlighted while Chat is on screen. While the list loads, it shows placeholder rows, and with no chats it says “No conversations yet.” If the list cannot load, it says “Could not load chats.” with a Try again button, so a failed read never looks like an empty list.

New chat opens an empty conversation, and so does ⌘N in the Chat tab.

Right-click a saved chat for Rename and Delete. With a chat focused, Return renames it and ⌘⌫ deletes it:

- **Rename** opens a dialog and calls `chat.rename`. The row stays where it is, and later Dream runs keep that title.
- **Delete** hides the chat, and removes it once you can no longer undo it.

A delete runs in these steps:

1. The chat leaves the list, and a toast shows its title and Undo for 5 seconds.
2. When the toast closes, Sage calls `chat.delete`.
3. Sage removes the chat’s SQLite rows and the memories Dream took from it.
4. Sage ends the chat’s eve session, so eve deletes what it stored for it, as [Chat storage](storage.md#eves-session-files) explains.

If Sage locks or quits before step 2, it saves the delete and runs it after the next unlock of the same journal, as [Waiting deletes](storage.md#waiting-deletes) explains.

Deleting the open chat shows a new chat, after waiting for any message that is [still on its way](#while-a-message-is-on-its-way). Undo brings the chat back and reopens it. Deleting chats from Settings clears the open chat the same way.

The Chat tab also holds [Memories](memories.md#the-memories-screen). While Memories is open, the Chat tab stays current and the Memories row is highlighted. The Chat tab keeps what was last open in it, so it goes back to Memories if Memories was the last screen open there.

## The open chat

Sage opens on a new chat. Its header is empty.

Today’s date, such as Monday, November 23, and a greeting sit above the message box, in the middle of the pane. The greeting follows the hour:

- “Good morning.” from 5 AM to noon
- “Good afternoon.” from noon to 5 PM
- “Good evening.” the rest of the day

The greeting turns over at 5 AM, noon, and 5 PM, and the date at midnight. Coming back to the window after the Mac has slept reads the clock again. `frontend/src/lib/greeting.ts` holds the hours, and `frontend/src/hooks/use-greeting-now.ts` holds the timer.

The first message moves the box to the bottom of the pane. The Ollama and agent warnings show above the box, as they do on a saved chat.

A saved chat’s header shows its title, the day it last changed in lighter text, such as Friday, October 2, 2026, and a ⋯ menu with Rename and Delete.

The transcript, a shadcn `MessageScroller`, opens at the chat’s latest message.

A message you send moves near the top of the pane, under the end of the previous reply. Its reply comes in below it, and once the reply fills the pane, the transcript follows it. Scrolling up stops the transcript there, and the arrow at the bottom returns to the latest message.

Visiting another screen does not stop the chat. The conversation stays in place, out of sight, so a reply that is still coming in keeps streaming and saving.

When you come back to Chat, the transcript and its scroll position are as you left them. Opening the chat that is already open, from its row or from a search hit, leaves the conversation as it is. A menu, a dialog, or a full-screen table or diagram that was open in Chat closes when you leave.

The address bar follows Chat:

- `#/chat/new`: a new chat
- `#/chat/<id>`: that saved chat

`#/chat`, `#/home`, an empty hash, and any hash Sage does not know open `#/chat/new`. When a new chat saves, `#/chat/new` becomes `#/chat/<id>` without adding a history entry.

Back and Forward move between the chats you opened, and reloading the page reopens the same view. After an unlock, the hash brings back the screen from before the lock. The rules live in `frontend/src/lib/route.ts` and `frontend/src/hooks/use-route-sync.ts`.

Settings is a dialog over the screen, not a screen of its own (`settings-dialog.tsx`). The Settings row in the sidebar and ⌘, open it. Its sections run down its left side under two headings, drawn like the sidebar’s date headings:

- **Local AI**: Agent, Dream, Dictation, and Models
- **Privacy**: Security and Data

While it is open, the address is `#/settings` for Agent, or `#/settings/dream`, `#/settings/dictation`, `#/settings/models`, `#/settings/security`, or `#/settings/data`. Back, Esc, the close button, or a click outside closes it and leaves the screen under it as it was. A reload or an unlock with a settings address opens the dialog over a new chat.

## Dictating a message

A mic button sits in the message box, beside the model picker. Only a live conversation has one, and it is hidden on a Mac that cannot dictate. ⌘D does the same while Chat is on screen. [Dictation](../dictation.md) explains the engine and the permission.

Dictated words go to the end of the box as they settle, with the space they need. You press Send as usual.

The grey words, the ones that have not settled, show in a muted line under the box. They are not in the box, so Send never carries them.

Dictation ends when you press Send, open another chat, or leave Chat for another screen. Each of these drops the grey words, and the words that settled stay in the box.

Dictation also ends when Dream starts and turns the box off. The grey words then join the settled ones in the box.

The code in `chat/chat-dictation.tsx` registers the box with `DictationProvider` as the place the words go. Only one dictation runs at a time, so the entry mic is off while this one is on.

## Search

⌘K opens the search dialog, and so does the Search row in the sidebar. The dialog opens on the tab for the screen behind it: Conversations on Chat, Journal on Journal, and Memories on Memories. Only a memory build has the Memories tab.

Over Settings, it opens on the tab for the screen under the dialog. All stays one click away. `searchTabFor` in `frontend/src/lib/search-hits.ts` picks the tab.

Each tab calls its own command:

- **Journal**: `journal.search`
- **Conversations**: `chat.search`
- **Memories**, in a memory build: `memory.search`
- **All**: every tab’s command, with up to 25 hits from each

Switching tabs without changing the query reuses the lists already loaded.

The Memories tab finds topics. A query matches a topic’s name or other name, one of its lines, or its note, and About you’s lines and note. A hidden topic never shows.

A topic is one row: its name, when it was last mentioned, and a second line that says how it matched:

- **A name**: the line is blank
- **Another name**: “Also called Danny”
- **A line**: the words around the match
- **A note**: “Your notes: …”

[Memories](memories.md#bridge-commands) explains the command.

Choosing a hit opens it:

- A journal hit opens the Journal tab with that entry.
- A conversation hit opens the Chat tab with that conversation. If the hit has a `seq`, Chat scrolls to the matching message, and a title-only hit opens it without scrolling. A hit in the chat that is already open scrolls to its message without reading the chat again.
- A memory hit opens the Memories screen, in the Chat tab. A hit on About you opens the About you tab, and a hit on a topic opens that topic’s pane on the Topics tab, at `#/memories/topics/<id>`.

## Streaming a turn

`useEveAgent` manages the session with the eve server. The screen passes it:

- A `headers` callback that asks `chat.agentToken` before each request whether Chat can take one, plus the headers described in [The eve app](eve-app.md#choosing-the-model-for-each-request). In `make dev` it also sends the token from that command as `Authorization: Bearer`.
- The saved events and session of the conversation’s last eve session, when you reopen it
- A `fetch` that tells it at once when that session is gone, as [Chat storage](storage.md#recovering-a-session-that-ended) explains
- Lifecycle callbacks that save the turn
- A `baseUrl`: empty during `make dev` so `/eve` goes through the Vite proxy, or `http://chat.sage.invalid` in a packaged app. That address is made up. `chat-relay.ts` hands every request for it to Sage, as [The Chat screen’s requests](../security/agent-server.md#the-chat-screens-requests) explains.

Once a chat has saved, each request also sends `x-sage-chat-id`, so `search_chats` leaves that chat out.

A message must fit in one bridge call. That is about 980,000 plain letters, and less with many quotes or line breaks, which take more room. The limit is the same in `make dev`.

A longer message stays in the box, and Chat shows “This message is too long to send. Shorten it, then try again.”

A reopened conversation waits for Sage’s Chat server before it resumes the stream. After you send, Chat shows a pulsing leaf where the reply will start.

The first text, thinking, or tool row replaces it. The Send button shows a spinner while the leaf shows, and a Stop button while the reply streams.

With Thinking on, qwen3.5 sometimes writes a draft reply, then a `</think>` tag on a new line, then the reply again. Chat shows only the text after the last `</think>` that starts a line. While the reply streams, the draft shows until the first words after the tag arrive.

When nothing follows the last tag, Chat shows the last text before it. A `</think>` inside a sentence stays, since there the model is writing about the tag. `frontend/src/lib/chat/reply-drafts.ts` holds the rule.

Chat saves each reply’s text the same way, so search, Dream, `get_chat`, and the exported transcript read only the reply. A chat saved by an older Sage keeps the draft and the tag, so those still read them, though Chat shows the chat without them.

## Tool rows

When the model searches the journal or past chats, or reads an entry or a chat, Chat draws one row for the step. A row stays closed until you click it. While the step runs, its label shimmers and there is nothing to open.

A search row’s label quotes the words the model searched for, such as ‘Searched journal for “sad”’. A search by time alone says “Searched journal”.

The row opens to a card. When the model searched by time, the card’s first line names the days, such as “Entries from Thu, Oct 1 to Sat, Oct 31”. Each entry it found follows, with its title and a short date such as “Sun, Sep 27”.

A search with no matches says “No matching entries”. The note the model reads about its results stays out of the card.

Reads that come one after the other share one row, such as “Read 3 entries”. Thinking or text between two reads starts a new row.

An entry the model reads twice shows once. Click an entry to open it in the Journal tab. Thinking from one model step shares a row, and each step’s thinking gets its own.

A search of past chats works the same way, with a label such as ‘Searched chats for “Jason”’, or “Searched chats” for a search by time alone. Each chat it found shows its title and the date of its best match. A search with no matches says “No matching chats”.

Reads of chats share a row such as “Read 2 past chats”, apart from reads of entries. Click a chat to open it, scrolled to the message the model found.

A failed step shows its error as one sentence inside the row. A failed read in a group shows as “Could not read 1 entry”.

A read you stopped is not a failure: it leaves the group, and a group of stopped reads shows “Stopped”. Other tools, such as `facts__search_memories`, show their parameters and result as plain text.

### Tool groups

Tool rows that come one after the other fold into one closed row, with the thinking before, between, and after them. A single tool row with thinking next to it is a group. Text ends a group, and a tool row with only text around it stays a row of its own.

eve lists a model step’s thinking after the step’s tool calls, because it marks the thinking done only once the calls are written. Chat moves each step’s thinking back before the rest of its step, where the model wrote it. `thinkingFirst` in `frontend/src/lib/chat/assistant-runs.ts` does this.

While the reply can still add to the group, its title shimmers and says what the model does now. That is the label of its last tool row, such as ‘Searching journal for “sad”…’ or “Reading 2 entries…”, or “Thinking…” while thinking streams.

Once text follows the group, or the reply ends, the title sums up the group instead. It has one phrase per tool, in the order the model first called it, such as “Searched journal, read 2 entries, searched memories”. A tool called more than once says how many times, such as “Searched journal 2 times”.

The summary shows no failures. A failed call counts like any other, and its own row in the group shows the error. A stopped call reads unfinished, such as “Searched journal, reading 1 entry”, with “Stopped”.

Click the title to see each row below it, at the same indent.

`frontend/src/lib/chat/assistant-runs.ts` decides which parts share a row, and which rows share a group. `frontend/src/lib/chat/tool-group-title.ts` writes a group’s title, and `frontend/src/components/chat/tool-group.tsx` draws the group. `journal-tool-cards.tsx` and `chat-tool-cards.tsx` draw the cards.

### Thinking times

A thinking row says “Thinking…” while it streams, then a time such as “Thought for 7 seconds”. The time runs from the start of the model step, eve’s `model.started` event, to the end of the thinking, its `content.completed` event. So it includes the wait before the model’s first token.

Chat reads both times from the chat’s saved events, so a reopened chat shows the same times, and so does a chat saved before eve 1.0. A row with no time, such as thinking that took under half a second, says “Reasoning”. `frontend/src/lib/chat/thought-times.ts` works out the times.

## Saving and reopening

The screen saves a chat only between streams, never in the middle of one. Reopening a chat resumes its last eve session and draws earlier sessions above it as history. [Chat storage](storage.md#when-chat-saves) covers when the screen saves, how a chat resumes, and how Chat recovers a session that ended.

### While a message is on its way

A message is part of its chat once the server has taken it and the chat has saved the id of the session it is in. Until then the chat keeps its place in the pane, for 2 seconds at most. **New chat**, ⌘N, opening another chat, and deleting the open chat all wait.

Without the wait, the message could go to a session that no chat points to, and the text would be gone. A message that Chat sends again, because [its session ended](storage.md#recovering-a-session-that-ended), counts as still on its way.

How the wait ends decides what happens next:

- **The message is part of its chat**: what waited runs, in the order you asked for it.
- **The send fails**: Chat drops **New chat** and opening another chat. You stay in the chat, with the text back in the message box and the reason above it.
- **The session id can’t be saved**: Chat drops them too. The message and its reply show in the chat, with the reason above the message box.
- **2 seconds pass**: Chat drops them too, since the message may still arrive. Ask again, and they run at once.

Deleting the open chat always shows a new chat once the wait ends.

The wait is a few hundredths of a second, and it grows with the number of saved chats. A second Return before the message is part of its chat sends nothing. A pane that closes before the message goes out, as on a lock, never sends it.

`frontend/src/lib/chat/message-send.ts` has the steps of a send, and `pane-hold.ts` beside it holds the wait.

## The model picker

The picker lists pulled chat models from `ollama.models`, without the embedding model or cloud models. It has three rows:

- **Context length**: opens a menu from 4K to 256K. You can change it only on a new chat, before the first message. After that, the row shows a lock where the other rows show a chevron.
- **Thinking**: a switch
- **Model**: opens a menu with a search box and the model list

The picker shows each model by name, such as Qwen 3.5 9B MLX for `qwen3.5:9b-mlx`, and hovering a row shows its tag. The search box matches both. [Model names](../models.md#model-names) explains where the names come from.

A new chat starts with the Model, Thinking, and Context length defaults from Settings > Agent, which `settings.models` reads. A change in the picker changes only the open chat. The defaults are rows in `app_setting`, so Delete all data keeps them.

Defaults left unset are `qwen3.5:9b` if that model is pulled, otherwise the first chat model, with Thinking on and a context length of `32768`.

Versions before Settings > Agent kept the last pick in local storage under `sage-chat-prefs:v1`. The first unlock after an update saves that pick as the defaults, unless Settings already has some, and removes the key. `ModelSettingsProvider` (`model-settings-provider.tsx`) does this, and Chat and Settings read the defaults from it.

Each saved conversation keeps its own model, Thinking setting, and context length, and opening it restores them:

- Changing the model or Thinking on a saved chat writes it through `chat.savePrefs` and does not move the row in the list.
- The context length is set before the first message and never changes after that.
- Older rows with no stored model use the `modelId` of the last `model.started` event, without eve’s `ollama/` prefix. For an old step that named no model, eve’s converter writes `unknown`, and Chat skips those.
- Older rows with no Thinking setting use the Thinking default for new chats, and older rows with no context length use `32768`.

## When the message box is off

The message box is off, and you can’t send or dictate, at these times:

- Dream is running. The box says “Sage is dreaming… chat pauses until it finishes.”
- Sage is still converting chats [saved before eve 1.0](storage.md#chats-saved-before-eve-10). The box says “Sage is updating chats from an older version… chat pauses until it finishes.”
- Local AI is down, or no chat model is downloaded, as [When Ollama is down](#when-ollama-is-down) explains.
- The agent is down, as [When the agent is down](#when-the-agent-is-down) explains.

What you had typed stays in the box. `isChatComposerLocked` in `chat-provider.tsx` decides this.

## When Ollama is down

If local AI is down, Chat shows the “Local AI isn’t running” notice above the prompt, as [Models](../models.md#when-ollama-is-not-running) explains. With no local chat models, the notice says “No chat models” and asks you to download one in Settings › Models. Either way the composer stays off.

## When the agent is down

Chat checks `/eve/v1/health` every 4 seconds while the window is visible and needs a JSON body of `{ "ok": true }`. A 200 HTML page from a missing server does not count. A hidden window skips the check and runs it once when it comes back.

While a packaged Chat server is starting, Chat checks every 250 ms and stays in its checking state, so the first page load does not flash a warning. After 8 seconds with no healthy answer, Chat shows the warning. A `chat.agent` status other than `starting` or `ready` shows it at once.

A packaged app asks `chat.agent` first on every check, and asks health only when that command reports `ready`. The command says whether Sage’s own server holds the port, and health says whether that server answers. You can’t send a message until both are ready.

A saved chat opens at once, and its session resumes when Sage’s server is there. It waits up to 30 seconds for the server, as [Who gets the token](../security/agent-server.md#who-gets-the-token) explains.

A message never waits. If the server is gone when you send, the text goes back in the message box and Chat shows why above it.

A `port_busy` status keeps Chat down with “Port 2001 is already in use, so Chat cannot start.” Sage Local names port 2002.

When the agent is down, a warning above the prompt says why and the composer stays off:

- **During `make dev`**: start the agent with `npm --prefix agent run dev`. Health alone decides, because the agent runs on its own.
- **In a packaged app**: the reason comes from `chat.agent`. This copy may be incomplete, the app may need a rebuild so the agent is inside the bundle, or port 2001 (2002 in Sage Local) may be taken.

The page’s `connect-src` list leaves out the Chat port, so the web view refuses to connect to it.

## Bridge commands

While Sage is locked, every command below fails with `Locked`, except `chat.requestCancel`, which only stops requests. While Sage encrypts or decrypts the journal, or rebuilds its file afterwards, the commands that read or change chats and instructions fail with `Securing`.

- `chat.list`: each chat’s id, title, and the time it last changed, and the ids of the chats [saved before eve 1.0](storage.md#chats-saved-before-eve-10) that are not converted yet
- `chat.search`: looks through titles and messages, as [Searching transcripts](storage.md#searching-transcripts) explains
- `chat.get`: one chat, read in parts, as [Opening a conversation](storage.md#opening-a-conversation) explains
- `chat.save`: creates or updates one chat, sent in chunks, as [The save protocol](storage.md#the-save-protocol) explains
- `chat.savePrefs`: saves the model and Thinking picked for a chat
- `chat.rename` and `chat.delete`: rename or delete one chat
- `chat.agent`: whether Sage’s own Chat server is running, and the reason when it is not
- `chat.agentToken`: whether Chat can take a request now, as `listening`. In `make dev` it also gives the token.
- `chat.request` and `chat.requestCancel`: send one request to packaged Chat, and stop one or all of them, as [The Chat screen’s requests](../security/agent-server.md#the-chat-screens-requests) explains
- `agent.instructions.get`: the text of `instructions.md` as `builtin`, and your own instructions from Settings > Agent as `user`
- `agent.instructions.save`: saves your instructions, up to 8 KB. Empty text removes them. The agent reads them once for each eve session, so a chat keeps the old ones until its session ends.
