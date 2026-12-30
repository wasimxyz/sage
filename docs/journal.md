# The journal

This page explains the sidebar and the Journal tab, and how entries are written, saved, imported, exported, and searched. The screen code is `frontend/src/components/editor.tsx` and `frontend/src/components/journal-provider.tsx`. Storage is the journal section of `src/journal.zig`.

The window has two columns: the sidebar and the main pane. The sidebar has two tabs, Chat and Journal.

A switch of two icon buttons at the right end of the title bar row, beside the traffic lights and the sidebar button, picks one. Sage opens on the Chat tab, with a new chat.

Each tab has its own rows at the top, then its list, newest first, under gray date headings. Dream and Settings sit at the bottom on both tabs.

Settings opens as a dialog over the screen, and closing it leaves the screen as it was. Its sections run down the left, under the headings Local AI and Privacy.

⌘B hides the whole sidebar, except while the cursor is in an entry’s text, where it makes text bold. The code is `frontend/src/components/app-sidebar.tsx`, `frontend/src/lib/sidebar-tab.ts`, and `frontend/src/components/list-row.tsx`.

Each tab keeps what was last open in it until Sage locks or quits. Journal comes back to the same entry.

Chat comes back to the same chat, or to Memories if Memories was the last screen open in it. [The Chat frontend](agent/frontend.md#the-chat-tab) covers the Chat tab.

## The Journal tab

The Journal tab’s rows are New entry, Search, and Import. Import opens the same picker and preview as File > Import. Under them, the list groups entries by their day, newest first, under gray headings such as Today or 2 weeks ago, as [How dates read](#how-dates-read) explains.

Each row shows the entry’s title. Its date, such as Sun, Sep 27, shows only while you hover over the row or focus it.

Click a row to open the entry in the main pane, and right-click it for Delete. With no entries, the list says “No entries yet.”

Journal always holds an entry. The first visit shows a blank new entry, which saves only once you type in it.

New entry and ⌘N start another. Deleting the open entry shows a blank new entry in its place.

The address bar follows the tab. `#/journal` is a new entry, and `#/journal/<id>` is a saved one. A new entry’s first save turns `#/journal` into `#/journal/<id>` without adding a history entry, as a new chat does.

## What an entry holds

Each entry is one row in `journal_entry`:

- `id`: the entry id. Chat tool output, the model’s own history, and memories name entries by it (`entry-12`), so Sage never gives an id to a second entry.
  - `entry_id_counter` holds the highest id given out, and a new entry takes the next one.
  - Deleting an entry, or all of them, does not lower it.
- `entry_date`: the calendar date of the entry, as `YYYY-MM-DD`
- `title` and `body`: the text you wrote, encrypted when encryption is on
- `body_format`: `markdown` for entries the editor saves, or `plain` for older entries
- `word_count`: the number of words in the body, readable even with encryption on
- `updated_at`: when the entry last changed, which tells embeddings and Dream the entry needs work

An entry has two kinds of vector, and Chat’s search reads both:

- **Chunks**, in `entry_embedding`: Sage cuts the text into pieces of about 1,200 bytes, packing whole paragraphs, and embeds each one. A paragraph longer than that is split. Chunks need only the embedding model, not Dream.
- **The summary**, in `entry_summary`: Dream’s short summary of the entry, with its own vector. `embed_version` says which recipe made that vector. A summary at version 0 keeps its text and gets a new vector made from it, and search skips it until then.

## Writing and saving

The editor is TipTap with Markdown support. Sage saves one second after you stop typing, through `journal.save`, and stores the body as Markdown. Older `plain` entries open as plain text.

Sage also saves the open entry before it locks, except when the Mac goes to sleep, as [Saving before a lock](security/lock.md#saving-before-a-lock) explains. It does the same before it quits, as [Saving before a quit](#saving-before-a-quit) explains.

An entry’s body can hold up to 1 MiB. Past that, Sage refuses the save and says “This entry is too long to save. Shorten it, and Sage will save it.”

A save that fails for another reason says “Could not save this entry.” Sage tries any failed save again when you type, press ⌘S, or try to leave the entry. Until a save works, the text is only in the editor.

Long bodies travel to the core in 32 KiB chunks, as [Architecture](architecture.md#large-values) explains. When the core refuses a body over 1 MiB, it drops the chunks it already holds.

Opening another entry, starting a new one, and going to Chat or Memories all save the open entry first. If that save fails, Sage stays and says “This entry did not save, so Sage kept it open.” Only a new entry with nothing in its title or body lets you go.

Settings still opens, because the entry stays under it. The rules live in `frontend/src/lib/leave-entry.ts`.

Locking Sage, reloading the page, and quitting go ahead even when the save failed. The text that did not save is lost, so copy it somewhere else first.

There is no Underline button, and ⌘U and ⇧⌘U do nothing. Text underlined in an older entry stays underlined, and Sage saves it as `++text++`.

Text you type after it is not underlined, and pasted underline is dropped. Plus signs with a space after them, as in `C++ and C++`, stay plain text. The rules live in `frontend/src/lib/legacy-underline.ts`.

⌘S saves at once and shows “Sage saves your entry automatically.”

### Saving before a quit

A quit ends Sage within a few milliseconds, and the page hears nothing first. So Sage holds the quit until the open entry is saved:

1. Sage is asked to quit: by **Sage > Quit Sage**, by closing the window, from the Dock, at log out or restart, by an update, or by `kill`.
2. The core sends the page `quit:pending`.
3. The page saves the open entry, with its title and the words typed since the last save.
4. The page answers with `quit.saved`.
5. Sage quits.

The core waits up to one second for that answer, and then quits without it. So a page that has crashed or cannot answer delays the quit by a second at most.

A locked Sage quits at once. If the save fails, Sage still quits, and the words typed since the last save are lost.

AppKit asks Sage only once. A second request to quit while the first one waits, such as `kill` after **Quit Sage**, quits at once. A force quit, a crash, or a power cut gives the page no time either, so those can still lose the words typed since the last save.

`quit.saved` only ends a wait a quit started. At any other time it changes nothing, so the page cannot quit Sage with it.

The Native SDK’s macOS host has no hook for this, so `src/quit_save.zig` adds one to the host’s app delegate and replaces one in its window delegate. If a newer SDK renames or changes what Sage uses, Sage quits as before, with no wait. The tests in `src/quit_save.zig` fail first, because they check the pinned SDK’s source.

## Dictating

⌘D, or the mic button in the entry header, turns on dictation. Your words appear in the entry as you speak, grey at first and then as normal text, and Esc or ⌘D stops it. They land at the cursor, or at the end of the body when the title has focus.

After you stop, a **Tidy** button cleans up the words from that dictation, and the selection menu has a **Tidy** button for any plain paragraphs you select. Dictated words are saved like typed ones. [Dictation](dictation.md) has the details.

## Opening and switching entries

Opening an entry is not an edit. Each entry opens with an empty undo history, so ⌘Z cannot undo the opening or bring back the text of the entry you had open before.

A new entry starts the same way, and the title box is read-only while an entry loads. The reset lives in `frontend/src/lib/editor-history.ts`.

If an entry fails to open, Sage shows an error, and the editor still holds the entry you had open.

Sage does not save what you type there, because it would land in the wrong entry. It tells you so instead. Open another entry, then this one again.

⌘N starts a new entry in the Journal tab and a new chat in the Chat tab, which holds Chat and Memories. It does nothing while Memories holds text you have not saved, or while a dialog, popover, or menu is open, Settings included. The rules live in `frontend/src/lib/new-shortcut.ts`.

## Embedding entries

Sage embeds an entry you changed through `embeddings.generate`, about 30 seconds after you stop typing. Leaving the entry, pressing ⌘S, or opening Settings embeds it at once.

When Sage loads your entries, at launch or after an unlock, it also embeds what still needs a vector:

- entries that were never embedded, or were saved since
- chats with messages that are not indexed yet
- summaries whose vector is from an older recipe
- the topic and About you lines that Dream wrote and that have no vector, which a switch of the embedding model leaves behind

If Ollama is down, or the embedding model is not downloaded, Sage tries that pass again every 15 seconds.

If you save an entry while Sage embeds it, Sage drops that embedding, because it was made from the old text. The next one reads the new text.

For `nomic-embed-text`, Sage puts `search_document: ` in front of each chunk and summary it embeds, and `search_query: ` in front of a search. The other models Settings > Dream lists get prefixes of their own, and a model it doesn’t list gets none. [Dream](dream.md#embedding-prefixes) explains why.

Saving also marks the entry for the next [Dream](dream.md), which refreshes its summary.

When you delete all of an entry’s text, the save also deletes its chunks and its summary, so search by meaning can’t find the old text. The title stays searchable.

Versions up to 0.6.10 kept both, and the pass that runs when Sage loads your entries deletes what they left. It misses an entry you emptied in 0.6.9 or older while Sage was embedding it or Dream was reading it, because those rows can be newer than the save. **Delete embeddings** in Settings > Data clears them.

## How dates read

The headings in the sidebar’s lists of entries and conversations count back from today:

- **The last week**: by day, such as Today, Yesterday, or 3 days ago
- **Up to a month**: by week, such as 2 weeks ago. 1 week ago covers 7 to 13 days back.
- **Up to a year**: by month, such as 3 months ago
- **Older**: by year, such as 2 years ago

A day after today shows a short date, such as Nov 8, with the year when it is not this year, such as Jan 2, 2027. The headings turn over at midnight. `formatSidebarAge` in `frontend/src/lib/format-date.ts` holds the rules, and `groupByAge` in `frontend/src/lib/age-groups.ts` puts the rows that share a heading together.

The editor shows the full date under the title, such as Friday, October 2, 2026, followed by when you last edited the entry. An open chat shows the day it last changed in lighter text next to its title, in the same full form.

The code is `frontend/src/lib/format-date.ts`.

## Importing Markdown

File > Import opens a file picker through `journal.importDialog`. You can pick several `.md`, `.markdown`, or `.txt` files of up to 1 MiB each. Sage reads only the files you picked, through `journal.readFile`, and shows a preview before it saves anything.

For each file, Sage takes the title and date from the first place that has one:

- **Title**: the `title` in frontmatter, then the first `#` heading, then the file name
- **Date**: the `date` in frontmatter, then a `date:` line in the body, then the date the file was created

Sage looks for the heading and the `date:` line only in the first 20 lines after the frontmatter. It takes a heading it uses as the title out of the body, and the `date:` line too.

After you confirm, Sage saves the entries, and embeds them if Ollama is running and the embedding model is downloaded. If not, it embeds them at the next launch, unlock, or Dream.

The Import step of [First-launch setup](onboarding.md#step-3-import) opens the same picker and preview.

## Exporting

File > Export and Settings > Data > Export data write a `sage-export-YYYYMMDD` folder inside a folder you pick. `journal/` holds one Markdown file per entry, and `conversations/` holds the chats, as [Chat storage](agent/storage.md#exporting-conversations) explains. The files are plaintext, even when encryption is on.

The folder picker runs in the core through `journal.exportDialog`, and `journal.export` writes only to the folder it returned. The web view never names the destination, and each export needs a new pick.

## Searching entries

⌘K, or the Search row in the sidebar, opens the search dialog.

From the Journal tab, the dialog opens on its own Journal results, and All is one click away. Those results come from `journal.search`, which matches the query against titles and bodies, newest first and capped at 25. Choosing a hit opens that entry in the Journal tab.

Search runs once you stop typing for 300 ms. The last results stay up until the new ones arrive, so the list does not blank out while you type.

With encryption on, SQL cannot match text inside ciphertext. Sage decrypts each entry in memory and matches there instead, as [Encryption at rest](security/encryption.md#searching-encrypted-entries) explains.

Chat finds entries a different way. It ranks them three times, and merges the three rankings:

- **By summary**: how close the summary’s vector is to the question
- **By chunk**: how close the entry’s best chunk is, so an entry that Dream hasn’t summarized can still be found
- **By words**: the words of the question in the title and body, so a name or a rare word finds the entries that hold it even when their vectors miss

Chat can limit the search to a time such as “last week” or “in March”. [The eve app](agent/eve-app.md#tools) covers that tool, and [Searching](architecture.md#searching) covers how Sage ranks. Sage keeps no keyword index, so these words are read from the entries at the moment of the search.

## Deleting entries

Delete an entry from its row (right-click, or press ⌘⌫ with the row focused) or from the ⋯ menu in the editor. The entry leaves the list at once, and a toast with its title offers Undo for 5 seconds.

Undo brings the entry back with the text you had typed. If the entry cannot save, Sage keeps it and says so.

Deleting the open entry shows a blank new entry, and Undo opens the entry again.

Sage deletes the entry when the toast closes. It also tries when you close the window. Until then, search and the list leave it out.

Starting Dream or an export finishes the delete first.

A locked Sage cannot delete anything, so if it locks or quits during the wait, it saves the delete and runs it after the next unlock of the same journal. Until then the entry stays in your journal. [Waiting deletes](agent/storage.md#waiting-deletes) explains how Sage tells journals apart.

`journal.delete` removes one entry, its embeddings and summary, and every memory, topic mention, and support for lines that Dream wrote from it. Settings > Data can delete every entry at once, as [Chat storage](agent/storage.md#deleting-data) explains.

## Bridge commands

While Sage is locked, every command below fails, except `quit.saved`. `journal.tidy`, `embeddings.status`, and `embeddings.generate` answer “Sage is locked.”, and the rest fail with `Locked`.

- `journal.list`: each entry’s id, date, title, word count, and format, newest first
- `journal.get`: one entry, read in slices
- `journal.save`: creates or updates one entry, sent in chunks
- `journal.delete`: removes one entry
- `journal.search`: text search over titles and bodies
- `journal.tidy`: cleans up spoken or selected text with the Tidy model and answers with the new text, as [Dictation](dictation.md#tidy) explains
- `journal.importDialog` and `journal.readFile`: pick Markdown files and read them
- `journal.exportDialog` and `journal.export`: pick a folder and write the export
- `quit.saved`: the page’s answer to `quit:pending`, as [Saving before a quit](#saving-before-a-quit) explains. It answers while Sage is locked too.
- `embeddings.status`: whether Ollama is running and the embedding model is pulled
- `embeddings.pending`: lists the ids of what needs embedding, at most 4,096 in each list:
  - `ids`: entries that were never embedded, or were saved since
  - `chatIds`: chats with messages to index. This list has no next page, and a chat past the limit waits for a later pass or Dream.
  - `summaryIds`: entries whose summary vector is from an older recipe
  - `lineIds`: topic and About you lines that Dream wrote and that have no vector
  - `moreEntries`, `moreSummaries`, and `moreLines` say another page follows. `{ "entryAfter", "summaryAfter", "lineAfter" }` asks for it, with the last id of each list.
- `embeddings.generate`: embeds one thing, and answers `chunks`, `dimensions`, and `model`. The payload picks what:
  - `{ "id" }`: one entry. When the entry was saved after the call read it, the call writes nothing and answers `chunks` 0. For an entry with no text, it deletes the chunks and the summary, and answers `chunks` 0 too.
  - `{ "chatId" }`: the next messages of one chat. The answer adds `more`, which says to call again.
  - `{ "summaryId" }`: one entry’s stored summary again. It makes no summary, and it writes only when the summary is still the one it read, so a newer summary from Dream is never overwritten. The answer adds `updated`.
  - `{ "lineId" }`: one line that Dream wrote. It makes a new vector from the stored wording. The answer adds `updated`, which is false when the line had a vector already or changed during the call.
