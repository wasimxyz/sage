# Dream

This page explains Dream, the job that catches up on entries and chats that changed since its last run. It covers what Dream does in each build, how you start it, what the sidebar shows while it runs, and [why an entry can be missed](#why-an-entry-was-missed).

The code is in these files:

- `src/dream.zig`: the run
- `src/topics.zig`: the names and lines steps
- `frontend/src/components/dream-provider.tsx`: what the page knows about the run, and its messages
- `frontend/src/components/dream-nav.tsx`: the sidebar button and its dialogs
- `frontend/src/components/settings-dream.tsx`: Settings > Dream, which picks the summary and embedding models

## What Dream does

Dream does different work depending on whether the build has memory on. [Memories](agent/memories.md) explains that build option.

In every build, Dream:

- Refreshes stale embeddings for each changed entry, in chunks of about 1,200 bytes
- Writes a short summary of each changed entry and embeds it. Chat ranks each entry by its summary and by its chunks, so an entry with no summary can still show up in a search by meaning. A search by date lists it either way.
- Writes a short title for each changed chat from its last four User and Sage messages. It skips chats you renamed.
- Writes a summary of each changed chat and embeds it. Chat lists these summaries when it looks up the chats from a time.
- Embeds the User and Sage messages of each chat that the Chat screen hasn’t indexed yet, up to 1,024 per chat. [Chat storage](agent/storage.md#the-message-index) explains the index.

The summary model reads only the start of a long text. A summary reads the first 24 KiB of an entry or a chat, so the end of a longer one is not in it. A title reads the first 8 KiB of its four messages.

In a memory build, Dream also:

- Lists the people, places, pets, and projects that each changed entry or chat names, and records which sources mention which topic, as [Reading names](#reading-names) explains
- Picks the sentences in each changed entry or chat where you say something lasting about yourself, as [About you](#about-you) explains
- Picks the sentences that say something lasting about each topic that has a page, as [Writing lines](#writing-lines) explains

## Embedding prefixes

An embedding model reads a stored passage and a search query differently, and Ollama adds nothing to tell them apart. So Sage puts a prefix in front of each text it embeds. For `nomic-embed-text`, the default:

- `search_document: ` for an entry chunk, an entry summary, a chat message, a chat summary, and a line Dream picks for a topic page or About you
- `search_query: ` for the query of a search of entries, chats, or topics, and for the newest message when Chat recalls memory before a turn

Settings > Dream lists three embedding models. Each has its own prefixes and its own search cutoffs in `embed_models` in `src/ollama.zig`. The prefixes come from each model card, and the cutoffs were measured against `nomic-embed-text` on the dev seed:

- `nomic-embed-text`: the prefixes above
- `embeddinggemma`: `task: search result | query: ` before a query, and `title: none | text: ` before a passage
- `qwen3-embedding:0.6b`: an `Instruct:` line before a query, and nothing before a passage. Sage loads it with a 2,048-token context, the one `nomic-embed-text` loads with. Ollama would otherwise give it 32K tokens on a Mac with a lot of memory, which takes 4.5 GB.

A listed tag that names a size takes only that size. `qwen3-embedding:latest` is the 8B model, so Settings > Dream shows Qwen 3 Embedding 0.6B as not downloaded until `qwen3-embedding:0.6b` is.

`SAGE_EMBED_MODEL` can name a model outside the list. Another size of a listed model gets the listed size’s prefixes and cutoffs. A model the list doesn’t hold at all gets no prefix and `nomic-embed-text`’s cutoffs.

A change to the prefixes means embedding everything again. Migration `0027_embed_prefixes.sql` did that for the first ones: it cleared the chunk and chat message vectors, and set each stored summary’s `embed_version` to 0.

The pass that runs when Sage loads your entries embeds them again, with no model but the embedding model. A summary keeps its text, and only its vector is made again, so Dream does not summarize the entry again. Until then, search skips that summary and counts it as one it can’t compare.

## No more extraction

Dream does not ask the summary model for profile sentences, facts, or events. Entries and chats are the record of what happened, and a page holds your own sentences from them, as [Memories](agent/memories.md#what-sage-remembers) explains.

A journal from an older Sage can still hold facts and events, and Dream does not read them again. The ones you pinned, edited, or added move into your notes once after unlock, and the rest are deleted, as [Memories](agent/memories.md#your-old-facts-and-events) explains. Their rows stay in the file until then.

## Reading names

In a memory build, Dream lists the names in each changed entry or chat. A name is a person, a place, a pet, or a project. [Memories](agent/memories.md#topics-and-mentions) says what Sage keeps from them.

- **What it reads**: only your own words, which are an entry whole or the User messages of a chat. Sage cuts the text into windows of about 8 KiB at paragraph breaks, asks about each, and joins the answers. A source of more than 32 windows is read up to there.
- **The shape of the answer**: Sage sends a JSON schema in the request’s `format`. The prompt shows the same schema and three examples, one of them empty. A window lists at most 24 names, each with a kind and up to 3 other names the text gives it.
- **Steady settings**: temperature 0 and a fixed seed, with the cap on the reply that [Thinking and limits](#thinking-and-limits) explains. Sage adds the labels `Text:` and `JSON:` around the window, so a prompt file cannot leave them out.
- **What Sage keeps**: a name only when its window holds it as a whole word. A name that starts with a capital must match the capitals, so Will is not the verb in “I will go”. A possessive such as “Mom’s” holds the name Mom.
- **Words without spaces**: Han characters and kana each count as a word, as they do in search, so a Chinese or Japanese name needs no spaces around it. A space in a name matches a line break or several spaces too.
- **What Sage drops**: an other name that its window does not hold, and the names I, me, Sage, and User. A reply that holds no names, or none the text holds, ends with no topics.

Sage then matches each kept name to a topic it already has, hidden ones included:

- A name matches a topic’s name or other name, ignoring case and a possessive.
- When it matches none, Sage tries the other names the text gives it.
- A hidden topic’s name adds no mention and makes no new topic.
- A name that still matches nothing makes a new topic, with the other names the text gave it.

A mention is one topic and one source that names it. A source records at most 64 topics.

One write then does the rest, for that source alone:

1. It replaces the source’s mentions. One from an entry is dated by the entry’s date. One from a chat is dated by the local day of its newest User message, or the day the chat began when its messages carry no time.
2. It deletes each topic Dream made that no source mentions now, with its other names. A topic you pinned or hid stays, and so does one you made.
3. It marks the source as read by this step.

The write is dropped when the source was saved after Dream read it, and the source stays pending for the next Dream. A lock or a delete during the step drops the item too, so a source is never marked read after half its text.

## Writing lines

In a memory build, a topic that is not hidden has a page when at least 3 sources mention it, or when you pinned it. [Memories](agent/memories.md#topic-pages-and-about-you) says what a page holds. Dream picks lines for each mention of such a topic, one model call per mention.

A line is one of your own sentences. The model only picks sentences, by quoting them, and never writes one, because a rewrite can change who a sentence is about.

1. Sage builds the excerpt: the paragraphs of the source’s own words that name the topic or one of its other names, up to about 1,500 bytes. It finds a name by the rules of the [names step](#reading-names). An excerpt with no paragraph ends the step for that mention, with no call.
2. It sends the topic’s name and other names, the day the source was written, and the excerpt. A source’s own words are an entry whole, or the User messages of a chat.
3. The model answers with up to 3 quotes, which are sentences copied word for word from the excerpt. Each says something lasting about the topic, such as who they are, what they do, how they relate to you, their plans, or a change in their life. The model skips what happened in one moment.
4. Code turns each quote into a line, as [From quote to line](#from-quote-to-line) explains.
5. Sage embeds each line that passes, as a stored passage, and one write merges them into the page.

Each request has the same settings as the names step: a JSON schema in `format`, temperature 0, a fixed seed, and the same cap on the reply. The schema is `{ "quotes": [string] }`, with at most 3 quotes. The prompt shows the schema and three examples, one of them empty and two that skip a sentence about a single moment.

The prompt says to copy each quote exactly, and that an empty list is a fine answer. Sage adds the `The text is dated`, `Topic:`, `Text:`, and `JSON:` labels, so a prompt file cannot leave them out.

## About you

In a memory build, Dream also reads each changed entry or chat for sentences where you say something lasting about yourself. They become suggestions on the About you tab. Chat reads only the ones you add, as [Memories](agent/memories.md#about-you) explains.

- **What it reads**: only your own words. A source of more than one window of about 8 KiB gets one call for each window, up to 3, and most sources get one.
- **The request**: the same as for [Writing lines](#writing-lines), with no topic and two examples. It asks for lasting things you say about yourself: your work, where you live, people close to you, what you care about, your plans, or a change in your life. It skips what happened in one moment.
- **The checks**: the same as for a topic’s lines, except that a sentence needs a first-person word instead of a name.
- **When it is done**: a source with no words of yours needs no call, and still marks the step done. `dream_state.about_version` records the version of the step that last read each source.

A source gives at most 9 suggestions. A sentence you dismissed does not come back, and a sentence you already added gains this source as one more source that says it.

## From quote to line

Code turns each quote into a line before anything is saved. It drops the quote when:

- it is empty or too long, or has fewer than 2 words
- it is not in the text the model read, ignoring case, spacing, and punctuation

Otherwise it widens the quote to the whole sentence, or sentences, it sits in. The line is that text as you wrote it, word for word, with a `User:` label and Markdown marks left off and runs of spaces made one.

- **Where a sentence ends**: at every line break, and at a `.`, `!`, or `?` that has a space or the end of the text after it. A closing quote or bracket after the mark stays with the sentence.
- **What does not end one**: the mark inside 3.5 or example.com, an abbreviation such as Dr., St., or e.g., and an initial such as the J. in “J. Smith”. A sentence that does end with one of those runs into the next, which keeps more of your words, never less.
- **A long sentence**: a line is at most about 400 bytes. A longer sentence is cut at a space around the quote, and an ellipsis marks each end that is cut.
- **A cut paragraph**: an excerpt or a window can cut a long paragraph in the middle of a sentence. A line from that sentence gets an ellipsis where it was cut, so part of a sentence never reads as the whole one.
- **Markdown marks**: an entry is Markdown, so a line leaves out bold `**` marks and the marks at the start of a line. Those are a list item’s `-`, `*`, or `+`, a task’s `[ ]` or `[x]`, a heading’s `#`, and a quote’s `>`. A mark needs a space after it, so a hashtag stays.

Then code drops the sentence when:

- it is a topic’s line and does not name the topic. It must hold the topic’s name or an other name as a whole word. A name that starts with a capital must match the capitals, and “Mom’s” holds the name Mom.
- it is an About you line and has no first-person word: *I*, *I’m*, *I’ve*, *I’d*, *I’ll*, *me*, *my*, *mine*, or *myself*
- it repeats a sentence of the same reply, ignoring case, spacing, and punctuation
- it is the same sentence as a line you hid, or the first sentence of a Dream line you edited and then hid, ignoring case, spacing, and punctuation

When the text holds the quote more than once, code takes the first place whose sentence names the topic, or has a first-person word for About you. “Said she loves the garden” can sit in Mom’s sentence first and in Priya’s after it.

A line keeps your own *not*, *might*, and *if*, because nothing in it is reworded. “I might move to Austin” stays exactly that.

The model never writes a date. Code sets a line’s day:

- A line from an entry takes the entry’s date.
- A line from a chat takes the local day of the message where its quote starts, or the day the chat’s mention is dated when that message has no time.
- The line keeps its own time words, such as “last summer,” so Chat can read them against the day.

## Merging lines

Dream only adds. The model never sees a line a page already has, and nothing it writes replaces one.

Two lines are the same only when they are the same sentence, ignoring case, spacing, and punctuation. A line that says the same in other words is a line of its own. After the checks, one write does the rest for the mention:

1. It deletes this source’s support for the topic’s lines.
2. It compares each new sentence with the topic’s lines that are not hidden, and with the first sentence of each line you edited. A sentence that is the same adds this source, its day, and itself as the quote as support for that line.
3. Any other sentence is inserted with this source as its only support.
4. It deletes each Dream line that no source supports now, unless you pinned or hid it, and each line you wrote stays.
5. It marks the mention as read.

A source supports a line once, so a sentence that appears twice in one source makes one line. [Memories](agent/memories.md#how-your-edits-stay-after-dream) explains what stays.

Reading a source’s names again replaces its mentions, so it first deletes that source’s support on every topic page. The lines are written again after. Its support on About you stays until the About you step reads the source again.

A line keeps a vector, made from its sentence, so that `facts__search_memories` can find a page by meaning. The vector plays no part in merging.

The write is dropped, and the mention stays pending, when one of these happened since the job began:

- The source was saved.
- You renamed, merged, or edited the topic, which moves its `version`.
- The topic was hidden, or its mention is gone.
- Data was deleted.

A lock or a delete ends the job before it writes.

## What counts as changed

An entry or chat is pending when its `updated_at` is newer than the time Dream last finished it. Dream records that time per source in the `dream_state` table.

- Saving an entry bumps its `updated_at`.
- Saving a chat bumps its `updated_at` only when the transcript changes. Reopening a chat or changing its model does not.
- A chat with no User or Sage text is skipped until its transcript changes.
- An entry with no text gets no chunks and no summary. If it is pending and still has some from an older version, Dream deletes them. [The journal](journal.md) explains the pass that cleans up the rest.
- An entry or chat you save while Dream works on it stays pending. Dream drops the chunks, summary, and chat title it made from the old text, and the next Dream reads the new text.

Dream also repairs sources whose embeddings or summaries are missing, for example after Settings > Data deletes them. That repair does not read names or lines again.

In a memory build, a source is pending for names too, in two cases:

- Its text changed, so Dream reads its names again.
- No Dream has read its names, or one read them with an older version of the names step. `dream_state.scan_version` records the version.

The second case is how a journal that already had entries gets its topics. A build with memory off lists no names work, so the sidebar dot clears in it.

The About you step is pending in the same two cases, and its version is `dream_state.about_version`.

A mention is pending for lines when both of these hold:

- Its topic has a page.
- Its `lines_at`, the time its excerpt was last turned into lines, is empty or older than its source’s `updated_at`.

A mention waits while its source still waits on the names step, because that step replaces it. A build with memory off lists no lines or About you work.

A mention with no excerpt, and a source with no words of yours, are marked done with no call. So nothing stays pending for ever.

## How a run works

1. You click Dream in the sidebar and confirm with **Dream** in the “Start dreaming?” dialog.
2. The page finishes any delete that still waits for its Undo, so Dream skips those rows.
3. `dream.start` checks that Ollama is running. It does not check the models.
4. Sage lists the pending entries and chats, entries first, and the mentions that wait for lines, and answers with how many there are in all.
5. A worker thread handles one item at a time, and the loop thread saves each result.
6. Sources go first. Then Dream lists the mentions that wait for lines, which those sources may have made, and works through them. The total grows to hold them.
7. The sidebar shows Dreaming… with a ring that fills from `dream:progress` events, and hovering the row shows the percent complete.
8. A message reports how many lines Dream saved, how many topics it found, and how many items failed.

While Dream runs, Chat’s message box is off and says “Sage is dreaming… chat pauses until it finishes.”

The last message reads like “Dream finished. Saved 12 lines and found 3 topics.” A count of zero is left out, and a run that did nothing says “Dream finished. Nothing new.” A run with failures starts with their count, as in “Dream finished with 2 failures. Saved 12 lines.”

The line work runs even when no source is pending.

Sage lists at most 4,096 sources at a time, and at most 4,096 mentions, because the store refuses a result of more than 8,192 rows. When a batch runs out, it lists the next one after the last item of the batch, so one run reaches every pending item. An item that fails stays pending for the next Dream.

The summary model is the one picked in Settings > Dream, or `qwen3.5:9b` when none is. `SAGE_SUMMARY_MODEL` wins over both. Each item reads the choice when it starts, so a change in Settings reaches the next item, even in a run that is going.

## Thinking and limits

Dream thinks whenever the summary model can. Before each item that needs that model, Sage asks Ollama’s `/api/show` what the model takes for `think`:

- A model that takes `true`, such as `qwen3.5:9b`, gets `"think": true`.
- A model that takes only levels, such as `gpt-oss:20b`, gets its default level, such as `"think": "medium"`.
- A model that can’t think, or takes only `false`, gets no `think` field.

The thinking comes back apart from the answer, and Sage keeps only the answer. A `<think>` block left in a summary is cut off.

Thinking takes time, so Dream’s calls to the summary model have no time limit. Such a call ends when you stop Dream, when Sage locks, when you delete data in Settings > Data, or when you switch the embedding model.

The short calls keep limits. The status check and `/api/show` get 10 seconds each, and each embedding call gets 2 minutes.

Each reply has a cap of 12,288 tokens, with the thinking counted, because a model can think in circles and never answer. When a reply reaches the cap:

1. Sage drops it.
2. If Dream sent `"think": true`, Sage asks once more with `"think": false`.
3. If that reply reaches the cap too, or Dream sent a level or no `think` field, the call fails. A chat keeps its old title. Any other call fails its item, which stays pending for the next Dream.

## Stopping Dream

While Dream runs, click Dreaming… in the sidebar. A dialog titled “Stop Dream?” says “What Dream finished stays saved. The next Dream picks up the rest.”

**Stop Dream** calls `dream.stop`, and the run ends with “Dream stopped.” The summary model’s call in flight ends, and its item stays pending. An embedding step that already started finishes its batches, and Sage drops the vectors.

## Switching the embedding model

Settings > Dream lists the three embedding models in [Embedding prefixes](#embedding-prefixes). One that isn’t downloaded reads “(not downloaded)” and can’t be picked. A button beside the picker, such as **Download EmbeddingGemma**, gets the chosen model if it is missing, or else the first other one that is.

Picking another model asks “Switch to {model}?” and says “Sage clears the search index and builds it again with the new model. Until it finishes, search finds less. Your entries, chats, summaries, and memories stay.”

**Switch** calls `dream.switchEmbedModel`, which stops a running Dream with no message and, in one write:

- saves the choice
- deletes the entry chunk and chat message vectors, and the chat index state
- sets each entry summary’s `embed_version` to 0, so it keeps its text and only its vector is made again
- clears the vector of each line Dream picked

Embed jobs that started before the switch drop their vectors, the same way they do after a delete in Settings > Data. The page then runs the stale pass, which embeds the entries, summaries, chat messages, and lines again. Until the pass finishes, search finds less.

A line Dream picked gets its vector from Dream’s wording, which an edited line keeps in `origin_text`. Chat summary vectors stay, because no search reads them.

## Swapping the prompts in eval builds

Dream’s prompts are six constants in `src/ollama.zig`: the entry summary, the chat summary, the chat title, the names, the sentences for a topic’s lines, and the sentences for About you. A build compiled with `-Dautomation=true`, like the one `make eval` runs, can replace them. Packaged builds and `make dev` cannot.

`SAGE_EVAL_DREAM_PROMPTS` names a folder. It may hold any of these files:

- `summary.md`: the entry summary prompt
- `chat-summary.md`: the chat summary prompt
- `chat-title.md`: the chat title prompt
- `names.md`: the names prompt
- `lines.md`: the prompt that picks the sentences for a topic’s lines
- `about.md`: the prompt that picks the sentences for About you

Each file replaces the matching prompt, and a missing file keeps the built-in one. Sage reads the folder once, at startup, so the prompts hold for the whole run.

`names.md`, `lines.md`, and `about.md` replace the prompt text only. The JSON schema in `format` stays fixed, and Sage still adds these parts, so a file cannot leave them out:

- `names.md`: the `Text:` and `JSON:` labels
- `lines.md`: those labels, the line that names the day the text is dated, and the `Topic:` line
- `about.md`: those labels, and the line that names the day the text is dated

Sage cuts any spaces and newlines off the end of a file and adds one blank line, as the built-in prompts end. A file with or without a final newline gives the same prompt.

If Sage cannot open the folder, or cannot read a file, it logs one line and keeps the built-in prompt. An empty file or one of 64 KiB or more does the same.

Other builds compile this code out, so they never look at the variable. `src/main.zig` gates `zero://inline` with the same build flag.

The eval suite sets the variable for you. A sweep lists folders from `agent/evals/content/dream-prompts/` in `dreamPrompts`, and the runner points the Sage it starts at each one. [Grading Dream](evals/dream.md#comparing-dream-prompts) explains how to compare prompts.

## A cloud summary model in eval builds

An eval sweep can name a cloud model, such as `claude-haiku-5-5`, as the summary model, as [Cloud models](evals/running.md#cloud-models) explains. The runner then sets `SAGE_EVAL_OLLAMA_PORT` to the port of its stand-in, which answers like Ollama.

Sage finds the port taken, starts no Ollama of its own, and sends every call there. Without the variable, Sage sends nothing to a server it did not start.

Only a build compiled with `-Dautomation=true` reads the variable, and the same flag gates it as `SAGE_EVAL_DREAM_PROMPTS`. Sage ignores a value that is not a port number, or that names port 11434, 11435, or 11437.

## The sidebar dot

While Dream is idle, a blue dot sits at the right edge of the Dream item when there is work to do. `dream.status` counts that work with the same query `dream.start` uses, so the dot matches what a run would do.

In a memory build the dot also shows names, About you suggestions, and topic lines Dream has not made yet, as [What counts as changed](#what-counts-as-changed) explains.

Edits to entries and chats do not reach the Dream provider, so it asks again every 15 seconds. The dot can take that long to appear after an edit. A hidden window skips the check and runs it once when it comes back.

Hover Dream to see when it last finished. While Dream runs, a ring takes the dot’s place and fills as Dream works, and hovering shows the percent complete, such as “42% complete”.

## When Dream cannot run

- **Local AI is down**: Dream reads the same check as Chat, every 4s. When that check says local AI is down, clicking Dream opens a dialog titled “Local AI isn’t running”, with a **Start local AI** button. Once local AI answers, the dialog asks you to confirm the Dream.
- **A model is missing**: the run starts anyway, and each item that needs the model fails and stays pending. The message counts the failures and does not name the model. Settings > Dream shows which one is missing, as “(not downloaded)”.
- **Sage is locked**: `dream.start` answers “Sage is locked.”, and the other Dream commands fail with `Locked`.
- **Sage locks during a Dream**: the Dream stops with “Dream stopped because Sage locked.” Items done before the lock stay saved, and the next Dream does the rest.

A lock cuts off the summary model’s call in flight. Dream makes no more calls to that model, including the next window of a source and the next call for lines. An embedding step that already started finishes its batches, unloads its model after each, and Sage drops the vectors.

The Dream dialog, the Chat screen, and Settings > Models can start local AI for you, as [Models](models.md#when-ollama-is-not-running) explains.

## Why an entry was missed

An entry or a chat can end a Dream without a new summary. Unless its line below says otherwise, it stays pending: it counts toward the [sidebar dot](#the-sidebar-dot), and the next Dream you start tries it again.

- **A model is missing**: a summary needs both the summary model and the embedding model, so the item fails without either. The message counts it as a failure. Download the model first, as [When Dream cannot run](#when-dream-cannot-run) explains.
- **A reply reached the limit**: the item fails, as [Thinking and limits](#thinking-and-limits) explains, and the message counts it. That holds for a reply about names or About you too, and the summary the item already made is dropped with it. If the same item fails every time, pick another summary model.
- **Local AI failed**: Ollama stopped during the run, or an embedding call passed its 2 minutes. The message counts the item as a failure. `ollama/serve.log` in the [data folder](architecture.md#the-data-folder) has Ollama’s own account.
- **It has no text**: there is nothing to summarize, so Dream marks it done and the message does not mention it. It is not pending. Dream reads it again once you save text in it, as [What counts as changed](#what-counts-as-changed) explains.
- **You saved it during the run**: Dream drops what it made from the old text, as [What counts as changed](#what-counts-as-changed) explains. The message does not count this as a failure.
- **You stopped Dream**: the message says “Dream stopped.” The item in flight is dropped, and the ones after it were not reached. [Stopping Dream](#stopping-dream) explains the rest.
- **Sage locked**: the message says “Dream stopped because Sage locked.” The item in flight and the ones after it wait, as after a stop.
- **Data was deleted, or the embedding model was switched**: either one stops the run with no message. [When data is deleted](#when-data-is-deleted) and [Switching the embedding model](#switching-the-embedding-model) explain them.
- **Sage quit**: the run ends with Sage, with no message.

The message counts failed items and names none of them. A failed item can also be a mention that waits for lines, not an entry or a chat.

## When data is deleted

Every delete in Settings > Data cancels a running Dream, with no message. A Dream item that started before a delete does not write the deleted rows back. Deleting an entry or a chat also deletes the memories, mentions, and support for lines that Dream wrote from it, as [Memories](agent/memories.md#when-you-delete-a-journal-entry-or-a-chat) explains.

## Bridge commands

While Sage is locked, `dream.start` answers “Sage is locked.”, and the other three fail with `Locked`.

- `dream.start`: checks that Ollama is running, then starts a run and answers with the number of items. It refuses with “Sage is already dreaming.” while a run is going, and with “Sage is securing your journal.” while a rewrite or file rebuild is running.
- `dream.status`: whether a run is going, how many items are done out of the total, when Dream last finished, and how many items are pending
- `dream.stop`: stops a running Dream and answers `{ stopped }`, which is false when no run was going
- `dream.switchEmbedModel`: switches to `{ family }`, one of the listed embedding models, and clears the old vectors. It is refused while `SAGE_EMBED_MODEL` is set. It answers like `settings.models`, which [Models](models.md#bridge-commands) explains.

## Window events

The core sends four events to the web view:

- `dream:started` with `{ total }`: the run began. `total` is the number of items, and it is 0 when nothing is pending.
- `dream:progress` with `{ done, total }`: sent after each item, and when Dream lists more work.
- `dream:finished` with `{ topics, lines, failures }`: the run reached its end. The numbers are the topics Dream made, the lines it saved, and the items that failed.
- `dream:failed` with `{ message }`: the run stopped before its end. The message is “Dream stopped.” or “Dream stopped because Sage locked.”, or says what went wrong, such as “Could not look up what to dream.”

A delete in Settings > Data and a switch of the embedding model end a run with no event. A Dream stopped while `dream.start` still waits for Ollama sends none either: that call fails with the message.
