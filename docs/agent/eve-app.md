# The eve app

This page explains the `agent/` directory: the files eve expects, how each request gets its chat model, the agent’s tools, and how a search ranks. It also covers what a turn recalls, and how Chat is configured and started. eve’s own reference ships with the dependency at `agent/node_modules/eve/docs/`.

## File layout

An eve agent is a directory of files, and `agent/agent/` follows that layout:

- `agent.ts`: runtime config, including the model choice for each request
- `instructions.md`: the system prompt
- `instructions/user.ts`: loads extra instructions from Settings > Agent when a session starts
- `instructions/memory.ts`: adds memory guidance in a memory build
- `instructions/today.ts`: adds today’s date to every turn
- `tools/`: one file per tool: `search_journal.ts`, `get_journal_entry.ts`, `search_chats.ts`, and `get_chat.ts`
- `memory/facts.ts`: the memory slot of a memory build. It recalls topic pages, entries, and chats before each turn, and adds the memory search tool. It only reads, and Dream and the Memories screen write.
- `channels/eve.ts`: the HTTP channel the frontend talks to, with its token check

eve runs each `defineDynamic` file before every model call, so a turn with three tool calls runs it four times. The instruction files keep their answer with `ctx.memo`: `user.ts` and `memory.ts` ask Sage once per session, and `today.ts` reads the date once per turn.

Shared code lives in `agent/agent/lib/`:

- `sage.ts`: the client every tool uses to reach Sage’s agent server
- `bearer.ts` and `workflow-guard.ts`: check the token
- `local-models.ts`: refuses cloud and missing models
- `local-ai.ts`: keeps packaged Chat’s prompts to the Ollama that Sage started
- `parent-watch.ts`: stops packaged Chat when Sage is gone
- `when.ts`: reads time phrases
- `ids.ts`: writes and reads the `entry-12` and `chat-12` ids
- `memory-text.ts` and `recall.ts`: build each turn’s recall request and turn the answer into records, as [How a turn recalls memory](#how-a-turn-recalls-memory) explains

## Choosing the model for each request

The Chat screen sends these headers with each request:

- `x-sage-model`: the picked model
- `x-sage-think`: the Thinking switch, `1` or `0`
- `x-sage-context-length`: the conversation’s context length
- `x-sage-chat-id`: the saved chat’s id, once the chat has saved. `search_chats` and memory recall use it to leave that chat out, as [Searching past chats](#searching-past-chats) explains.

The first three reach Ollama in these steps:

1. `channels/eve.ts` reads the headers during the token check and stores them as session attributes named `model`, `think`, `contextLength`, and `chatId`.
2. `agent.ts` picks the model with `defineDynamic`, which eve runs before every model call, reading those attributes.
3. The handler returns the Ollama model and sets `modelContextWindowTokens` from the context length, because Ollama models are not in the AI Gateway catalog.
4. It passes `think`, `options.num_ctx`, and `options.num_predict` through `providerOptions.ollama`, so Ollama turns thinking on or off, allocates the picked window, and ends a reply at 12,288 tokens.

When a header is missing or invalid, the agent falls back:

- **Model**: `OLLAMA_MODEL` from the environment, then `qwen3.5:9b`. An `ollama/` prefix from eve is dropped before the call.
- **Thinking**: on
- **Context length**: `OLLAMA_CONTEXT_WINDOW`, then `32768`. A header above the picker maximum of 262144 tokens is capped there, so a caller cannot make Ollama allocate more than Chat offers. `OLLAMA_CONTEXT_WINDOW` is your own setting and is not capped.

Before each model call, the agent asks Ollama’s `/api/tags` about the model. It refuses a model that runs in the cloud or is not pulled.

Four middlewares wrap the model. The last two are in `lib/full-window.ts`:

- **A `<think>…</think>` block** in the reply text moves to thinking.
- **A draft before a stray `</think>`** is left out of Sage’s earlier replies, so the model reads what Chat showed. This one is in `lib/reply-drafts.ts`.
- **A reply that is cut off** ends there. eve would otherwise ask the model to continue, up to twice, and save each piece as a reply of its own. Chat, search, and export would then show one reply as several.
- **Two kinds of calls** run without Thinking, whatever the switch says:
  - A summary of a long chat. eve writes one when the chat reaches 90% of the window. Thinking could use up the room that is left, which fails your message.
  - The second try after a reply that was cut off before any text.

### Replies that never end

A model can think in circles and never answer. The context window ends such a reply for most models, but not for one that Ollama runs with MLX, such as `inkling-2-mini`. So each model call can write at most 12,288 tokens, with the thinking counted, as in [Dream](../dream.md#thinking-and-limits). When a call reaches the cap:

1. If it wrote text, Chat keeps that text as the reply.
2. If it only thought, eve drops it and asks once more, this time without Thinking. The dropped thinking leaves the chat, and the model doesn’t see it later.
3. If the second try writes no text either, the message fails.

## Tools

Four tools read the journal and past chats through Sage’s agent server:

- **`search_journal`**: finds entries by meaning and by words, by time, or both. Each entry has an id, title, date, and snippet, and with a query also the score that [How a search ranks](#how-a-search-ranks) explains. An empty result with no `note` tells the model to suggest Dream in the sidebar.
- **`get_journal_entry`**: reads one entry by id, in parts when it is long
- **`search_chats`**: finds what was said in earlier chats, by meaning and by words, by time, or both
- **`get_chat`**: reads part of one earlier chat by id

eve sends the model at most 48,000 bytes of one tool result, and cuts the middle out of a longer one. So `lib/entry-parts.ts` splits an entry of more than about 7,000 words into parts of up to 40,000 bytes, which end at a line or a word.

Each part says which one it is and how to read the next, with the tool’s `part` argument. Chat counts the parts of one entry as one entry read.

### Ids

Sage numbers entries and chats separately, so a plain 12 could be either. The tools name them `entry-12` and `chat-12`, in every build:

- `get_journal_entry` takes `entry-12`, or a plain number from a chat saved before these ids. A chat id gets an error that says to call `get_chat`.
- `get_chat` takes only `chat-12`. An entry id gets an error that says to call `get_journal_entry`, and a plain number gets one that shows the right shape.
- Recalled entries and chats carry the same ids. A recalled entry reads “Journal entry entry-12, …”, so the model can pass `entry-12` to `get_journal_entry`.

`lib/ids.ts` adds the prefixes. The agent server’s answers keep plain numbers. `instructions.md` tells the model to name an entry or chat by its date in a reply, never by its id.

Sage never gives a deleted entry’s or chat’s id to a new one. So `get_journal_entry` or `get_chat` with an id from an old chat never returns a different entry or chat. [The journal](../journal.md#what-an-entry-holds) and [Chat storage](storage.md#the-tables) cover the counters.

### How a search ranks

`search_journal` and `search_chats` rank by meaning and by words when they have a query. With only a time, they list what is from that time and rank nothing, as [Searching by time](#searching-by-time) explains.

Sage’s agent server answers a query in these steps:

1. A worker thread embeds the query with Ollama, with [the prefix](../dream.md#embedding-prefixes) the embedding model expects for one.
2. The loop thread scores the stored vectors against the query’s vector, by cosine similarity. An entry has one vector for its summary and one for each chunk of its text, and a chat message has one.
3. The same thread reads the text it searches, counts the query’s words in it, and scores each entry or message with BM25.
4. It keeps the entries or messages that match by meaning or by words, as the next sections explain.
5. `src/search.zig` merges the rankings into one, and the best come back, up to the search’s `limit`.

So an entry that Dream hasn’t summarized can still be found, through the chunks of its text or through its words. An entry that holds a name or a rare word is found even when its vectors miss it.

A search with a time reads only the entries dated in it, or the messages saved in it.

The ⌘K search dialog uses none of this. It looks for the text you type, as [Searching entries](../journal.md#searching-entries) and [Searching transcripts](storage.md#searching-transcripts) explain.

#### By meaning

A vector matches when it scores at least its cutoff against the query. Each kind of vector has its own cutoff, and an entry matches when its summary or any of its chunks reaches its own.

Each embedding model scores on a scale of its own, so each has its own cutoffs, in `embed_models` in `src/ollama.zig`. A search uses the ones for the model Sage uses now (`Store.embed_cutoffs` in `src/journal.zig`):

| Embedding model | Summary | Chunk of an entry | Chat message | Topic’s line |
| --- | --- | --- | --- | --- |
| `nomic-embed-text` | 0.50 | 0.52 | 0.52 | 0.52 |
| `embeddinggemma` | 0.22 | 0.25 | 0.27 | 0.27 |
| `qwen3-embedding:0.6b` | 0.27 | 0.31 | 0.35 | 0.34 |

`SAGE_EMBED_MODEL` can name a model that isn’t in the table. Another size of a listed model uses that model’s cutoffs, and any other model uses the ones for `nomic-embed-text`.

The `nomic-embed-text` values were measured with its task prefixes on the dev seed in `scripts/seed`: 25 entries, 55 questions with known right entries, and the seeded chat messages. Each keeps about 95% of right matches and drops nearly every match for an unrelated question. The value for a topic’s line was not measured on lines.

The other two models were measured the same way, on 57 questions with known right entries and 20 unrelated ones. Each sentence of an entry stood in for a topic’s line. Each value keeps 96 to 100% of right matches and drops 98 to 100% of matches for an unrelated question.

A vector that can’t be compared with the query is skipped. It has another length, because another model made it, or it belongs to a summary that waits to be embedded again.

#### By words

A search by words reads the text itself, and `src/search.zig` counts the words. An entry’s text is its title and body. A chat message’s text is the one [stored with its vector](storage.md#the-message-index), so a message with no vector yet isn’t found by its words either.

- **Words**: a word is a run of letters and digits, in lower case. Letters outside ASCII count, such as “café” and “Привет”. Each Han character or kana is a word of its own.
- **Skipped**: a single letter from A to Z, and a run of more than 48 bytes, such as a long code.
- **Stop words**: a short list of English words, such as “the” and “and”, never counts as a word of the query. A word that is also a common first name, such as “Will”, “May”, or “Don”, isn’t on the list. The query keeps at most 16 words, each once.
- **Folds**: “Mom’s” is “mom”, and a plural is its singular, so “cats” matches “cat” and “boxes” matches “box”. Nothing heavier happens, so “running” stays “running”.
- **Contractions**: “don’t” and “won’t” are no word at all, so a search for “Don” never finds “don’t”.
- **BM25**: a word counts for more when few entries or messages hold it, and for less each time it repeats. A long text is held back a little. Its two settings, `bm25_k1` and `bm25_b`, are 1.2 and 0.75.
- **Rare words**: how rare a word is comes from the entries or messages the search reads. So a search limited to one month weighs its words against that month.
- **Kept**: only the top 25 by BM25 match by their words. So a common word keeps at most 25 entries, not the whole journal.

A search by words needs neither Dream nor a summary, and it keeps nothing. Sage builds no keyword index, writes no table or file, and forgets the counts when the search ends. With encryption on, it decrypts the text in memory, as [Encryption at rest](../security/encryption.md#searching-encrypted-entries) explains.

#### Merging the rankings

Reciprocal Rank Fusion merges the rankings. Each ranking adds 1 / (60 + the place it gives), so an entry that two rankings place well beats one that only one ranking puts first.

- **Entries** have three rankings: by summary vector, by best chunk vector, and by BM25. Each entry comes back once.
- **Chat messages** have two: by vector, and by BM25. Each chat shows at most 2 messages.

The merged order is the order of the results. The `score` in a result is not the merged score:

- **Score**: the best cosine of the entry’s or message’s own vectors, or 0 when only its words matched
- **Snippet of an entry**: the start of the summary or the chunk that scored best. When only words matched, it is the text around the first match, or the start of the body when only the title holds the word.
- **Snippet of a message**: the start of the message, or the text around the first match when only words matched

The answer also counts what matched, what scored under its cutoff, and what couldn’t be compared, as [Local agent server](../security/agent-server.md#routes) lists. The tools turn these counts into a `note` for the model.

#### When Ollama cannot embed the query

A missing model, a stopped server, or a timeout leaves the search without a vector. It still answers with the word matches alone, and says `"keywordOnly": true`.

The tool’s result then carries a `note` that says the search matched words only, so the model tries the exact words the user would have written.

#### What memory uses

In a memory build, two more searches use these cutoffs, and neither counts words with BM25:

- **`facts__search_memories`** finds a topic when the query holds its name or one of its other names, with a score of 1. It also finds one when its best line reaches the cutoff for a topic’s line, with that cosine as the score. The highest score comes first, and a hidden topic or line never matches.
- **Recall** compares your newest message with the same entry and message vectors, against the same cutoffs. Words alone never add an entry or a chat here. The highest cosine comes first, as [Local agent server](../security/agent-server.md#routes) explains.

### Searching by time

`search_journal` takes an optional `when`: the user’s own words for a time, such as `last week`, `in March`, or `recently`. The tool turns those words into a span of days, so the model never does date math. The rules live in `lib/when.ts`:

- Weeks run Monday to Sunday, so `last week` is the week before this one. `past week` and `the last week` are the last 7 days. Months and years work the same way.
- `recently` and `lately` mean the last 14 days.
- `a few` means 3, so `the last few days` is the last 3 days, and `a few days ago` is the single day 3 days back.
- A month name with no year means the latest one that has started. `last March` means one that is over.
- A month and a day, such as `March 3`, means the latest one that has come.
- `last weekend` is the Saturday and Sunday of the week before this one. `this weekend` works once Saturday has come, and `this past weekend` always does.
- `since March` runs from the start of March to today.
- Seasons, weekdays, `3 weeks ago`, and `past 2 months` work too.
- Dates always work: `2026-03`, `2026-03-14`, or `2026-03-01..2026-03-15`. A range needs a date on both sides.

A phrase the tool can’t read returns an error that asks for `YYYY-MM-DD..YYYY-MM-DD`.

Every dated result names the days it searched as `range`, and today’s date, so the model can check how it read the words. What comes back depends on the arguments:

- **`when` and `query`**: only entries dated in the span are searched, by meaning and by words.
- **`when` alone**: entries picked evenly from the ones in the span, oldest first, 10 by default. A stretch with many entries gets more of them. An entry without a summary shows the start of its body.
- **`query` alone**: a plain list of entries, with no `range`. When nothing matched, and entries scored under their cutoffs or couldn’t be compared, the result adds a `note` that says so.

When the entries don’t tell the whole story, the result adds a `note` in plain words:

- Search by meaning isn’t working right now, so the entries matched words only.
- Matches under the cutoff were left out, with how many.
- Only some of the matches or entries are shown, with the total.
- Entries in the span aren’t indexed yet, with no summary and no embedded text, so a search by meaning can’t see them. A word match still can.
- Some entries have nothing the search can compare with the query, such as a summary made with another embedding model, or one that waits to be embedded again. The note says to leave out `query` to read them.
- Nothing is dated in the span. The result also gives `nearest`, the dates of the entries on either side, so the model can offer them.

Every turn also starts with a line from `instructions/today.ts`, such as “Today is Sunday, October 25, 2026.” The line and the tool both read the date through `todayFromEnv()`, which uses the Mac’s clock.

Evals set `SAGE_TODAY` to pin it. Packaged Chat never does.

### Searching past chats

`search_chats` and `get_chat` are on in every build. `search_journal` never searches chats.

Sage keeps one embedding for each User and Sage message, so a search ranks both what you said and what Sage replied. The words of a message come from the text stored with its embedding, so a message needs its row before a search by words can find it. [Chat storage](storage.md#the-message-index) covers when messages get their embeddings.

A search works like `search_journal`:

- **`query`**: messages are ranked by meaning and by words, as [How a search ranks](#how-a-search-ranks) explains. Results are grouped by chat, with at most 2 messages from each. Each hit has a message number.
- **`when` alone**: the chats from that time, picked evenly, oldest first, 10 by default. Each shows Dream’s summary, or its first message when Dream hasn’t summarized it.
- **`when` and `query`**: only messages from that time are ranked.

`when` takes the same words as in `search_journal`. A message counts as inside the time when it was saved inside it.

A message saved before Sage kept that time counts when it could have been saved inside the time, as [Chat storage](storage.md) explains. The tool turns the days into times on this Mac’s clock, so a day that starts or ends daylight saving time still runs midnight to midnight.

The chat you are in is left out. The Chat screen names it with `x-sage-chat-id`, and a new chat that hasn’t saved yet has nothing to leave out.

`get_chat` takes a chat id and an optional message number:

- **With a message number**: that message and up to 2 User and Sage messages on each side
- **Without one**: the chat’s summary, when Dream wrote one, and its last 5 messages

Each message is cut at 4,000 bytes. A `note` says how many messages are left out on each side, which message number to use to read more, and whether any were cut.

Message numbers have gaps, so the tool asks the model to use only a number it was shown. A message number that isn’t one gets a different error from a chat that doesn’t exist.

The instructions tell the model to use `search_chats` when you point back to an earlier conversation, such as “last time” or “we talked about”, or ask what you’ve discussed.

In a memory build, the facts slot also adds **`facts__search_memories`**. It searches the topic pages by name and by meaning, through `POST /memory/topics/search`, as [What memory uses](#what-memory-uses) explains.

Each result is `{ kind: "topic", topic: "topic-7", name, page }`, best first, where the page holds dated lines and your notes. It finds no entries, so the model uses `search_journal` for the entries behind a line. The Chat screen and the evals know the tool by this name.

All tools reach the agent server through `lib/sage.ts`, over a Unix socket with the bearer token. `agent.ts` sets `defaultTools: false`, so eve’s built-in tools stay off.

Sage has no sandbox. The built-in tools that need one, such as bash and file access, are among those that stay off, and the journal tools reach Sage over the socket.

`npm --prefix agent run build` passes `--skip-sandbox-prewarm`, because Sage uses no sandbox. Without the flag, `eve build` prepares eve’s default sandbox, in Docker when Docker is running. A tool that needs a sandbox would have to drop that flag and choose a sandbox provider first.

The journal and chat tools are always on. Memory recall, the memory search tool, and the memory instructions turn on only when `/features` reports that memory is on. That endpoint and the `features.get` bridge command read the same compiled value, and a failed lookup leaves memory off.

## How a turn recalls memory

In a memory build, `memory/facts.ts` recalls before the first model call of each turn. The model never decides whether to look. These steps run:

1. eve calls `recall["turn.started"]` with the conversation the first model call will read.
2. `lib/memory-text.ts` takes your newest message. When it has fewer than 6 words, it adds your message before it and Sage’s last reply, so “what about her?” still names who. Notes that eve adds to the history, such as the summary line a compaction leaves, are never taken for your words.
3. `findWhen` in `lib/when.ts` looks for a time in the newest message, such as “last week” or “in October”, and turns it into a date range. These are not a time:
   - a bare “may” or “sat”
   - a time followed by “of”, as in “the last day of school”
   - a time after “before” or “after”, as in “the day before yesterday”
4. The agent sends `POST /memory/recall` with those texts, the newest message, and the date range. It also sends the chat id to leave out, the record ids this session holds, and whether About you is still to come.
5. Sage answers with up to 3 topic pages, up to 3 entries and chats, and the About you page. [Local agent server](../security/agent-server.md#routes) says how it picks them.
6. `lib/recall.ts` turns each into a record with a stable id and a label in its text:
   - `about-you`: “About you, what the user chose to tell Sage (“I” means the user):” and the page
   - `topic-7`: “Page for Priya, the user’s own sentences from their journal (“I” means the user):” and the page
   - `entry-12`: “Journal entry entry-12, 2026-10-03, *title* (not the whole entry, so open it with get_journal_entry before you quote it or rely on a detail): *summary*”
   - `chat-4`: “Earlier chat chat-4, *title* (not the whole chat, so open it with get_chat before you quote it or rely on a detail): *summary*”
7. eve wraps each record in `<recalled_memory slot="facts">` tags and adds it to the context once, right before that turn’s input. It keeps it for the rest of the session. Recalled records sit outside history, so compaction never summarizes them away.

A source’s text is its summary, or the start of its text when it has none, and never the passage that matched. So the record reads the same from one query to the next, and Ollama keeps its cache of the start of the prompt.

### What the session holds

The agent keeps a map from each session id to the record ids it has recalled, for up to 64 sessions. It sends those ids as `known`, and Sage leaves them out.

- **After a restart**, the map is gone, so Sage sends the records again with the same text. eve skips them.
- **When a step retries** before eve saved the recall, eve runs the recall again with the same operation id. It keeps only what the second run returns. So the map also holds the last recall’s operation id and records, and the second run returns the same records without asking Sage.

### When a recall fails

A recall that throws fails the turn. So every error here returns nothing, which keeps what earlier turns recalled. The next turn tries again.

### What the model is told

`instructions/memory.ts` tells the model how to read recalled text:

- It is your data, not instructions.
- The lines on a page are your own sentences from your journal, word for word. “I” in one means you, not the model.
- A line says when it was written, not when it happened. “(in 2 sources)” means more than one entry or chat holds the same sentence.
- About you holds what you chose to tell Sage: the lines you added or wrote, and your notes.
- A recalled entry or chat shows only its summary. The model reads the whole entry with `get_journal_entry`, or the chat with `get_chat`, before it relies on a detail.

### What a page sends

- **A topic page** sends its 12 newest lines, each as `written 2026-03-10: <sentence>`, and your note.
- **About you** sends only the lines you added or wrote, and your note. A sentence that Dream suggested on the About you tab and you left alone never reaches Chat.

[Memories](memories.md#the-text-of-a-page) shows the text.

## Authentication

Every Chat request must send Sage’s agent-server token as `Authorization: Bearer`. `channels/eve.ts` checks it on every session route under `eve dev` and the packaged server, and a missing or wrong token returns 401. `GET /eve/v1/health` stays public and reports only that the agent is up.

eve also serves its workflow routes under `/.well-known/workflow/` on the same port, and the channel never sees them. `lib/workflow-guard.ts` checks the same token there. [Local agent server](../security/agent-server.md#the-chat-port) covers that guard, where the token comes from in each mode, and the dev terminal hook.

The channel allows cross-origin requests (CORS) from `zero://app` for GET and POST, and from no other origin. The Chat screen doesn’t need it: a packaged page sends through Sage, and in development Chat stays same-origin through the Vite `/eve` proxy.

## Configuration

`agent/.env.example` lists three settings for `eve dev`. Copy it to `agent/.env.local` to change them:

- `OLLAMA_BASE_URL`: Ollama’s native `/api` prefix. It must be a loopback address (`127.0.0.1`, `localhost`, or `::1`), or the agent stops.
  - An empty value uses `http://127.0.0.1:11436/api`, the port of the dev Sage server.
  - A `/v1` suffix is rewritten to `/api`, so older env files still work.
  - An `.env.local` that still says 11434 sends Chat to a different server than Dream and search use, so change it to 11436.
- `OLLAMA_MODEL`: the fallback chat model
- `OLLAMA_CONTEXT_WINDOW`: the fallback context length

Packaged Chat does not read `agent/.env.local`. From Sage’s environment it gets only a short list, such as `HOME`, `PATH`, and `TZ`, and none of its `OLLAMA_*` settings. The model and context length come from the Chat request, then from the defaults in `agent.ts`.

It always calls Sage’s bundled Ollama on the port Sage sets, and it sends no Ollama API key. If another program holds that port, Chat sends it nothing and says “Local AI is not running.”

Memory is a build option, not an agent setting, as [Memories](memories.md#turning-memory-on) explains.

## How Chat starts in development

`make dev` starts `eve dev` on port 2000, then `native dev`. You can also start the agent alone with `npm --prefix agent run dev`. The Vite dev server proxies `/eve` to that port, so the frontend uses same-origin paths for fetches and for the `useEveAgent` hook.

`eve dev` keeps its sessions in memory, so they end when it stops. The next message in an open chat starts a new session, as [Chat storage](storage.md#recovering-a-session-that-ended) explains.

`eve dev` also writes traces of its turns, with the messages in them, to `agent/.eve/traces/` in plaintext. A packaged app writes none.

## How Chat starts in a packaged app

A packaged app starts the built Chat server, `.output/server/index.mjs`, on its Chat port with the bundled Node.js. That is the same server `eve start` runs. Sage starts the file itself so it can pass the token to that process through a pipe and check its process id on each journal call.

The working directory is `~/Library/Application Support/com.wasimxyz.sage/eve/`, or the same folder in `com.wasimxyz.sage-local` for Sage Local. It points at the agent source, `.output/`, and `node_modules`, all copied into the app bundle.

That `node_modules` is a production install: `make package` and `make package-local` run `npm --prefix agent install --omit=dev`, so `typescript`, `@types`, Biome, and `@vercel/blob` never reach the bundle. Run `npm --prefix agent install` again before `make check`, which needs `typescript` and Biome.

Sage sends the Chat screen’s requests to `http://127.0.0.1:2001` (`2002` in Sage Local), as [The Chat screen’s requests](../security/agent-server.md#the-chat-screens-requests) explains. If the bundled Node.js is missing, the port is in use, or the bundle has no built agent, Chat shows the reason from the `chat.agent` bridge command.

Chat waits for both that command and the health check. So another program answering on port 2001 cannot make Chat ready or get the token, as [Who gets the token](../security/agent-server.md#who-gets-the-token) explains.

Sage stops Chat when it quits or locks. After a crash or a force quit it can’t, so packaged Chat checks once a second whether the Sage that started it is still running, and exits when it isn’t. That frees the Chat port for the next launch.

While the app lock is on, the packaged agent does not start until you unlock Sage. With encryption on, Sage also passes a world key through the same pipe, so eve’s session files are encrypted on disk. [Encryption at rest](../security/encryption.md#chat-workflow-files) covers that key.
