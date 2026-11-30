# Dream

This page explains Dream, the job that catches up on entries and chats that changed since its last run. It covers what Dream does in each build, how you start it, and what the sidebar shows while it runs. The code is `src/dream.zig`, with `src/topics.zig` for the names and lines steps, and the sidebar button is `frontend/src/components/dream-nav.tsx`.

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
- Lists what each changed entry or chat says about you, as [About you](#about-you) explains
- Turns each mention of a topic that has a page into lines, as [Writing lines](#writing-lines) explains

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

## Writing lines

In a memory build, a topic has a page when it is not hidden and at least 3 sources mention it, or when you pinned it. [Memories](agent/memories.md#topic-pages-and-about-you) says what a page holds. Dream turns each mention of such a topic into lines, one model call per mention. A mention is a topic and one source.

1. Sage builds the excerpt: the paragraphs of the source’s own words that name the topic or one of its other names, up to about 1,500 bytes. It finds a name by the rules of the [names step](#reading-names). An excerpt with no paragraph ends the step for that mention, with no call.
2. It sends the topic’s name and other names, the day the source was written, and the excerpt. A source’s own words are an entry whole, or the User messages of a chat.
3. The model answers with up to 6 lines, each a short sentence and a quote.
4. Code checks every line, as [What the checks drop](#what-the-checks-drop) explains.
5. Sage embeds each line that passes, as a stored passage, and one write merges them into the page.

Each request has the same settings as the names step: a JSON schema in `format`, temperature 0, a fixed seed, and a cap of 1,024 tokens on the reply. The prompt shows the schema and three examples, one of them empty, and says the quote must be copied exactly and an empty list is a fine answer. Sage adds the `The text is dated`, `Topic:`, `Text:`, and `JSON:` labels, so a prompt file cannot leave them out.

## About you

In a memory build, Dream also reads each changed entry or chat for what it says about you.

- **What it reads**: only your own words. A source of more than one window of about 8 KiB gets one call for each window, up to 3, and most sources get one.
- **The request**: the same as for [Writing lines](#writing-lines), with no topic. The prompt asks for sentences about the writer with no subject, such as “Has been vegetarian since 2020.”
- **The checks**: the same as for a topic’s lines.
- **When it is done**: a source with no words of yours needs no call, and still marks the step done. `dream_state.about_version` records the version of the step that last read each source.

## What the checks drop

Code reads every line before anything is saved, and drops a line when:

- its text or quote is empty or too long, or the quote has fewer than 2 words
- its quote is not in the text the model read, ignoring case, spacing, and punctuation
- a number in the text, or a word that starts with a capital and does not start a sentence, is not a word of the quote. The topic’s own names are allowed without the quote. A word that starts a sentence counts too when the text the model read uses it as a name, so “Sam is moving” cannot come from a quote that says “She is moving.”
- the sentence the quote is in has a *not*, *never*, *maybe*, *might*, *if*, *thinking about*, *want to*, or a word that ends in *n’t*, and the text has none of those or a word that says the same, such as *plans* or *could*. That keeps “I might move to Austin” from becoming “Moved to Austin,” even when the quote leaves out the *might*. *May* with a capital inside a sentence is the month, not a doubt.
- it repeats a line of the same reply
- it says the same as a line you hid, or as Dream’s first wording of a line you hid, by its words or by its vector

The model never writes a date. Code sets a line’s day:

- A line from an entry takes the entry’s date.
- A line from a chat takes the local day of the message where its quote starts, or the day the chat’s mention is dated when that message has no time.
- The line’s text keeps its own time words, such as “last summer,” so Chat can read them against the day.

## Merging lines

Dream only adds. The model never sees a line a page already has, and nothing it writes replaces one. After the checks, one write does the rest for the mention:

1. It deletes this source’s support for the topic’s lines.
2. It compares each new line with the topic’s lines that are not hidden. A line whose vector is at least 0.90 close, or that has the same words, adds this source, its day, and its quote as support for that line. The 0.90 is a starting value that has not been measured yet. Two lines are never the same when one has a *not*, *might*, or a word like them and the other does not, or when both hold numbers and the numbers differ, because a vector puts “is moving” and “is not moving” close together.
3. Any other line is inserted with this source as its only support.
4. It deletes each Dream line that no source supports now, unless you pinned or hid it, and each line you wrote stays.
5. It marks the mention as read.

A source supports a line once, so two lines of one source that say the same make one line. Reading a source’s names again deletes that source’s support everywhere first, because the mentions are replaced, and the lines are written again after. [Memories](agent/memories.md#how-your-edits-stay-after-dream) explains what stays.

The write is dropped, and the mention stays pending, when the source was saved since the job began, the topic’s `version` moved because you renamed, merged, or edited it, the topic was hidden or its mention is gone, or data was deleted. A lock or a delete ends the job before it writes.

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

The About you step is pending in the same two cases, and its version is `dream_state.about_version`.

A mention is pending for lines when its topic has a page and its `lines_at`, the time its excerpt was last turned into lines, is empty or older than its source’s `updated_at`. A mention waits while its source still waits on the names step, because that step replaces it. A mention with no excerpt, and a source with no words of yours, are marked done with no call, so nothing stays pending for ever. A build with memory off lists no lines or About you work.

## How a run works

1. You click Dream in the sidebar and confirm.
2. `dream.start` checks that Ollama is running and that the summary and embedding models are pulled.
3. Sage lists the pending entries and chats, entries first, and the mentions that wait for lines, and answers with how many there are in all.
4. A worker thread handles one item at a time, and the loop thread saves each result. Sources go first. Then Dream lists the mentions that wait for lines, which the sources just read may have made, and works through them. The total grows to hold them.
5. The sidebar shows Dreaming… with a ring that fills from `dream:progress` events, and hovering the row shows the percent complete.
6. A message reports how many lines Dream saved, how many topics it found, and how many items failed. It reads like “Dream finished. Saved 12 lines and found 3 topics.” A count of zero is left out, and a run that did nothing says “Dream finished. Nothing new.” The run’s `dream:finished` event carries `{ topics, lines, failures }`.

The line work runs even when no source is pending.

Sage lists at most 4,096 sources at a time, and at most 4,096 mentions at a time, because the store refuses a longer list. When a batch runs out, it lists the next one after the last item of the batch, so one run reaches every pending item. An item that fails stays pending for the next Dream.

The summary model is `qwen3.5:9b` unless `SAGE_SUMMARY_MODEL` names another one. Each call has its own time limit: 10 seconds for the status check, 2 minutes for an embedding or a title, and 5 minutes for a summary, an extraction, one window of names, or one call for lines.

## Swapping the prompts in eval builds

Dream’s prompts are seven constants in `src/ollama.zig`: the entry summary, the chat summary, the chat title, the memory extraction, the names, the lines of a topic, and the lines of About you. A build compiled with `-Dautomation=true`, like the one `make eval` runs, can replace them. Packaged builds and `make dev` cannot.

`SAGE_EVAL_DREAM_PROMPTS` names a folder. It may hold any of these files:

- `summary.md`: the entry summary prompt
- `chat-summary.md`: the chat summary prompt
- `chat-title.md`: the chat title prompt
- `extract.md`: the memory extraction prompt
- `names.md`: the names prompt
- `lines.md`: the prompt for a topic’s lines
- `about.md`: the prompt for the lines of About you

Each file replaces the matching prompt, and a missing file keeps the built-in one. `extract.md` replaces the prompt text only. The JSON schema in `format` stays fixed, and Sage still adds the line that names the day the text is dated, so a file cannot leave either out. `names.md` works the same way: the schema stays fixed, and Sage still adds the `Text:` and `JSON:` labels. So do `lines.md` and `about.md`, which also keep the line that names the day and, for a topic, the `Topic:` line. Sage reads the folder once, at startup, so the prompts hold for the whole run.

Sage cuts any spaces and newlines off the end of a file and adds one blank line, as the built-in prompts end. A file with or without a final newline gives the same prompt.

If Sage cannot open the folder, or cannot read a file, it logs one line and keeps the built-in prompt. An empty file or one of 64 KiB or more does the same.

Other builds compile this code out, so they never look at the variable. `src/main.zig` gates `zero://inline` with the same build flag.

The eval suite sets the variable for you. A sweep lists folders from `agent/evals/content/dream-prompts/` in `dreamPrompts`, and the runner points the Sage it starts at each one. [Grading Dream](evals/dream.md#comparing-dream-prompts) explains how to compare prompts.

## The sidebar dot

While Dream is idle, a blue dot sits at the right edge of the Dream item when there is work to do. `dream.status` counts that work with the same query `dream.start` uses, so the dot matches what a run would do.

In a memory build the dot also shows names, About you lines, and topic lines Dream has not made yet, as [What counts as changed](#what-counts-as-changed) explains.

Edits to entries and chats do not reach the Dream provider, so it asks again every 15 seconds. The dot can take that long to appear after an edit. A hidden window skips the check and runs it once when it comes back.

Hover Dream to see when it last finished. While Dream runs, a ring takes the dot’s place and fills as Dream works, and hovering shows the percent complete, such as “42% complete”.

## When Dream cannot run

- **Local AI is down**: Dream reads the same check as Chat, every 4s. When that check says local AI is down, clicking Dream opens a dialog titled “Local AI isn’t running”, with a “Start local AI” button. Once local AI answers, the dialog asks you to confirm the Dream.
- **A model is missing**: Dream stops with a message such as “The summary model is not downloaded. Download qwen3.5:9b in Settings › Models.”
- **Sage is locked**: `dream.start` and `dream.status` answer “Sage is locked.”
- **Sage locks during a Dream**: the Dream stops with “Dream stopped because Sage locked.” The model call in flight finishes, but Dream drops its result and makes no call after it, including the next window of a source and the next call for lines. Items done before the lock stay saved, and the next Dream does the rest.

The Dream dialog, the Chat screen, and Settings > Models can start local AI for you, as [Models](models.md#when-ollama-is-not-running) explains.

## When data is deleted

Every action in Settings > Data cancels a running Dream. A Dream item that started before a delete does not write the deleted rows back. Deleting an entry or a chat also deletes the memories, mentions, and support for lines that Dream wrote from it, as [Memories](agent/memories.md#when-you-delete-a-journal-entry-or-a-chat) explains.

## Bridge commands

- `dream.start`: checks Ollama and the models, then starts a run and answers with the number of items
- `dream.status`: whether a run is going, how many items are done out of the total, when Dream last finished, and how many items are pending
