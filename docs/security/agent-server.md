# Local agent server

Sage’s Chat tools need to read journal entries and past chats, but the eve agent is a separate Node.js process that cannot open the SQLite file itself. Sage runs a small HTTP server inside the app so those tools can ask for a search, one entry, or part of a chat. This page covers how that server and the Chat port check who is calling, and [The eve app](../agent/eve-app.md) covers the agent.

The server only answers read requests. It never writes entries or chats.

## The socket

The server listens on a Unix socket under `/tmp`, with no TCP port, so other machines cannot reach it. Sage names the socket from a hash of the app data directory, so each copy of Sage gets its own short path. Sage sets the socket mode to `0600` after binding, and deletes any leftover socket file on launch and on quit.

## The token

At launch, Sage creates a random 32-byte token. A packaged Sage makes a new one each time it starts the Chat server, and the old one stops working.

Every request must send `Authorization: Bearer <token>`, and a missing or wrong token returns `401`. Sage hashes both tokens before comparing them, so a missing, short, or wrong token takes the same time and gets the same answer.

How the agent gets the token depends on how it started:

- **Packaged app**: Sage starts the agent and writes the token into a pipe the agent reads once at start, with the world key when encryption is on. On each connection, the server asks macOS for the caller’s process id and closes the connection unless it is the agent Sage started.
- **`make dev` and `make eval`**: the agent starts on its own, so Sage writes `{ "socket", "token" }` to `agent-server.json` with mode `0600`. The file is in `~/Library/Application Support/com.wasimxyz.sage-dev/` for dev builds, and in the throwaway `SAGE_DATA_DIR` for evals.

The build decides which way applies, not the environment alone. Every Sage that isn’t a [development build](../architecture.md#the-launch-environment) checks the caller and writes no file, whatever variables it starts with.

`agent-server.json` is how Sage and a separately started agent find each other, and a packaged app never writes it. Any process running as you can read it and call the server, but other user accounts cannot. Sage deletes the file on quit, and a missing file tells the agent tools that Sage is not running.

With memory on, `make eval` puts its recall proxy between the agent and Sage, as [What memory added](../evals/runs.md#what-memory-added) explains. The proxy listens on a socket of its own and writes a copy, `agent-server.recall.json`, that names that socket and keeps the token. Both have mode `0600`, and the proxy deletes both when it stops.

## Routes

In a build with memory off, the memory routes return `404`, including `GET /memory/about`, `POST /memory/topics/search`, and `POST /memory/recall`. The old `GET /memory/profile`, `POST /memory/facts/search`, and `POST /memory/events/search` are gone, and every build answers `404` for them.

- `GET /health`: confirms the server is up. It still needs the token.
- `GET /features`: reports whether this build has memory on
- `GET /local-ai`: the process id of the Ollama that Sage started, as `{ "pid" }`, or null while it does not hold its port. Packaged Chat asks for it around each connection to Ollama, as [Checking who holds the port](../architecture.md#checking-who-holds-the-port) explains.
- `POST /journal/search`: searches entries by meaning and by words. The body is `{ "query", "limit" }`. A `query` that isn’t text, or is too long, is a 400.
  - An optional `embedding` array skips Ollama and ranks with that vector. The vector must be made as a search query, with the model’s query prefix.
  - Three rankings feed one list: the summary vectors, the best chunk vector of each entry, and BM25 over each entry’s title and body. Reciprocal Rank Fusion merges them, and the results come in that order. [The eve app](../agent/eve-app.md#how-a-search-ranks) explains the words.
  - An entry is kept when its summary or a chunk reaches its own cutoff, or when it is among the top 25 by BM25. BM25 needs a word of the query that is not a stop word.
  - A result’s `score` is its best cosine, or 0 when only words found it. Its `snippet` is the summary or the chunk that scored best. For an entry only words found, it is the text around the first match.
  - The answer adds three counts. An entry that its words kept counts only in `matched`.
    - `matched`: the entries kept, before `limit`
    - `belowCutoff`: the entries compared, but under their cutoffs
    - `unreadable`: the entries with nothing that can be compared with the query, such as a summary made with another model or one that waits to be embedded again
  - When Ollama cannot embed the query, the route still answers 200 with the word matches alone and adds `"keywordOnly":true`. A missing model, a stopped server, and a timeout all end this way.
  - `from` and `to` (`YYYY-MM-DD`, both or neither) keep the search to entries dated in that span. Both must be real days, and `from` can’t be after `to`, or the route returns 400. The answer also gives `total` and `unsummarized` (entries that have words, but neither a summary nor embedded text), plus `nearest` when no entry falls in the span.
  - With `from` and `to` and no `query`, the route lists the entries in the span without ranking them or calling Ollama. It picks up to `limit` entries evenly from the entries in the span, oldest first, so a stretch with many entries gets more of them.
  - That list adds `total`, plus `nearest` when no entry falls in the span. An entry with no summary shows the start of its body.
- `GET /journal/entry/{id}`: one decrypted entry
- `POST /chats/search`: searches chat messages by meaning and by words. The body is `{ "query", "limit" }`, with the same optional `embedding` as journal search.
  - A message is kept when its vector reaches the chat cutoff of the embedding model Sage uses, or when it is among the top 25 by BM25 over its text. The cutoff is 0.52 for `nomic-embed-text`, and [How a search ranks](../agent/eve-app.md#how-a-search-ranks) covers the other models.
  - Reciprocal Rank Fusion merges the ranking by cosine with BM25 over the text stored with each message. Each chat shows at most 2 messages.
  - The answer adds `matched`, `belowCutoff`, and `unreadable`, as journal search does, plus `unindexed`: chats with messages that have no embedding yet. A search by words cannot see those either. Without a vector the answer says `"keywordOnly":true`, as journal search does.
  - `from` and `to` are ISO UTC times such as `2026-10-19T07:00:00.000Z`, both or neither, with `from` before `to`. They keep the search to messages saved from `from` up to, but not including, `to`. A message saved before Sage kept that time counts when its chat’s span, from `created_at` to `unstamped_until`, overlaps the time, as [Chat storage](../agent/storage.md#the-tables) explains.
  - `exclude` is a chat id to leave out, such as the one being answered.
  - With `from` and `to` and no `query`, the route lists the chats active in that time without calling Ollama. It picks up to `limit` chats evenly, oldest first, and adds `total`. Each chat has its summary, or the start of its first User message.
  - A bad time, an `exclude` that isn’t an id, or a `query` that isn’t text is a 400.
- `GET /chats/{id}`: part of one decrypted chat: its title, times, and summary, and its last 5 User and Sage messages. `?message={seq}` returns that message and up to 2 on each side instead.
  - An unknown chat is a 404 with `{ "error": "not_found" }`.
  - A `message` that is not a User or Sage message of the chat is a 404 with `{ "error": "message_not_found" }`, so the agent can tell the two apart.
  - Message numbers are event positions and have gaps, so only a number Sage has shown is sure to work.
- `GET /agent/instructions`: the extra Chat instructions saved in Settings > Agent, as `{ "user" }`. Missing text is an empty string.
- `GET /memory/about`: the About you page, as `{ "text" }`, or an empty string when the page has nothing. The text is built in code from the lines you added from Dream’s suggestions, the lines you wrote, and your note, as [Memories](../agent/memories.md#the-text-of-a-page) explains. A suggestion you have not added is left out.
- `POST /memory/topics/search`: the pages of the topics a query names or is close to. The body is `{ "query", "limit" }`, with the same optional `embedding` as journal search, which must carry the query prefix. The answer is `{ "results": [{ "topicId", "name", "kind", "pageText", "score" }], "belowCutoff", "keywordOnly" }`, best first.
  - A topic matches when its name or one of its other names is in the query as a whole word. A name that starts with a capital must match the capitals, so Will is not the verb in “I will”. Its `score` is 1.
  - A topic also matches by meaning. Its best line is compared with the query, and the `score` is that cosine. A line under the line cutoff of the embedding model Sage uses is left out and counted in `belowCutoff`.
  - The line cutoff is 0.52 for `nomic-embed-text`, a value that was not measured on lines. [How a search ranks](../agent/eve-app.md#how-a-search-ranks) covers the other models.
  - A hidden topic and a hidden line never match.
  - When Ollama cannot embed the query, the route still answers 200 with the topics found by name, and adds `"keywordOnly":true`.
- `POST /memory/recall`: what Chat adds to its context before a turn. The agent calls it once per turn, and each page and source it returns becomes one record that stays for the rest of the session.
  - The body is `{ "texts", "latest", "excludeChat", "known", "wantAbout", "from", "to", "chatFrom", "chatTo" }`, and only `texts` and `latest` are needed.
  - The answer is `{ "about", "topics": [{ "id", "name", "kind", "pageText" }], "sources": [{ "id", "date", "title", "text" }], "keywordOnly" }`.
  - `texts` is the conversation that names are matched in, and `latest` is the newest message. `known` lists the record ids the session holds, such as `topic-7`, `entry-12`, and `chat-4`, and Sage leaves those out. `excludeChat` is the chat being answered, and it must be an id.
  - A body that is not JSON, or has text of the wrong type, is a 400. So is one with more than 64 KiB of text in `texts` or in `latest`, or more than 4,096 ids in `known`.
  - **Topics**: a topic comes back when its name or one of its other names is in `texts` as a whole word, as for topic search. It needs a page, so a hidden topic never comes back. This step uses no model.
  - Topics are ranked by whether `latest` names them, then by how many sources mention them. At most 3 come back, and a page with no text is left out.
  - **Sources**: Sage searches only when `latest` has at least 6 words or names a topic. One query embedding then scores entry summaries, entry passages, and chat messages against the cutoffs in [How a search ranks](../agent/eve-app.md#how-a-search-ranks). Words never add a source here.
  - At most 3 entries and chats, taken together, come back, best first, leaving out `excludeChat` and the ids in `known`. A source’s `text` is its summary, or the first 600 bytes of its text when it has none. A chat’s `date` is the day it began.
  - `from` and `to` (`YYYY-MM-DD`) keep the entries to a span, and `chatFrom` and `chatTo` (ISO UTC times) keep the chats to one, as the journal and chat searches take them. Each pair needs both ends, or the route returns 400.
  - **About you**: `about` is the About you page when `wantAbout` is true, or null when the page is empty or was not asked for.
  - When Ollama cannot embed `latest`, the route still answers 200 with no sources and `"keywordOnly":true`. The topics and About you come anyway. Sage waits 10 seconds for the embedding, so a slow one costs a turn its sources and no more.

While Sage is locked, every route except `/health` returns `503` with `{ "error": "unavailable" }`. That lasts until Sage is unlocked and has finished securing the journal. A tool call that gets it tells the model “Sage returned HTTP 503.”

A request gets `409` with `{ "error": "locked" }` when the lock came after Sage accepted it, or while Sage is securing a journal that was already open. That tool call tells the model “The journal is locked. Ask the user to unlock Sage, then try again.”

## Limits and threads

The listener runs on its own background thread, not the window loop. It passes each connection to its own task and goes back to accepting, so a client that stops halfway through a request cannot hold up the others.

Each read waits at most two seconds for the rest of the request, and an unfinished request then gets `408` and the socket closes. At most 16 connections are served at once. Past that, Sage answers `503` with `{ "error": "busy" }` and closes.

Database work runs on the app’s loop thread, the same rule as the bridge. When a search body has no `embedding`, Sage embeds the query on a worker thread with the usual Ollama watchdog.

A search by words runs on the loop thread too. It decrypts the text it counts in memory, keeps no index, and writes nothing, as [Encryption at rest](encryption.md#searching-encrypted-entries) explains.

## The Chat port

The same token guards the Chat server on each build’s Chat port, as [Builds](../architecture.md#builds) lists. Session routes need `Authorization: Bearer <token>`, and a missing or wrong token returns 401. In `make dev`, they return 401 while Sage is locked too, because the channel asks Sage’s `/features` route first.

`GET /eve/v1/health` stays public and reports only that the agent is up.

Because health is public, a healthy answer does not prove the process on the Chat port is Sage’s agent. Only Sage knows whether its own server is there, so Chat asks the `chat.agent` bridge command first.

Each Chat caller gets the token its own way:

- **The Chat screen in a packaged app** never gets it. The screen hands each request to Sage, and Sage adds the token, as [The Chat screen’s requests](#the-chat-screens-requests) explains.
- **The Chat screen in `make dev`** reads it through `chat.agentToken`, which refuses while Sage is locked. It asks again for every request and keeps no copy.
- **Sage itself** sends it to cancel the turn and end the session of a chat you delete. It also ends a session that a chat moved off, and the ones left by an update whose eve can’t resume them. A worker thread does this, and zeroes its copy when it is done.
- **The agent in `make dev` and `make eval`** reads `token` from `agent-server.json` on each check, or from the recall proxy’s copy in a memory-on eval. Until that file exists, requests return 401.
- **The `eve dev` terminal** gets it from `agent/scripts/dev-auth-hook.ts`, which the `dev` script loads ahead of eve. On each `/eve/v1/…` request to `127.0.0.1`, the hook reads the token from `agent-server.json` and replaces the bearer eve built. It leaves Ollama requests alone, because they use other paths.
- **The `make eval` client** gets the token through `EVE_EVAL_AUTH_TOKEN`, in its Chat pass only, as [How a run works](../evals/runs.md#the-eval-server-and-its-token) explains.
  - The person and grade passes send no Chat messages and carry no token.
  - The AI Gateway keys for the cloud judge go to those client processes, and never to this server or the agent.
  - On the Claude plan, those processes start `claude` with no token of their own.

The hook reads the file on every request because Sage writes it after the `eve dev` terminal is already up. The terminal’s first `/eve/v1/info` request fails with 401 and the prompt still opens, and later requests carry the token. Health stays public, so `make dev` can wait on it before Sage starts.

`GET /eve/v1/info` returns the agent’s instructions and server paths, so eve serves it only to callers the channel allows. `make eval` reads it before any eval runs, and the `eve dev` terminal reads it too.

The Chat channel allows it for a caller with the token in `make dev` and `make eval`. A packaged agent, which Sage starts with `SAGE_AGENT_SOCKET`, allows it to no caller, so it returns 403 even with the token. The Chat screen never reads it.

### Who gets the token

Another program can take the Chat port before Sage’s own server does, or after that server exits. So a packaged Sage sends the token, and your messages, only while macOS says that the server Sage started is listening on `127.0.0.1` at the port:

- **`chat.agent`** reports `starting` until the server holds the port, and `ready` after that.
- **`chat.agentToken`** answers `"listening": false` at any other time, so Chat sends nothing. A saved chat waits up to 30 seconds for the server before it resumes. A message doesn’t wait: its text goes back in the message box, with the reason above it.
- **The Chat screen’s requests** check before and after they connect, as the next section explains.
- **The health check** waits for `ready` too.
- **Session controls** make the same two checks, as [Checking who holds the port](../architecture.md#checking-who-holds-the-port) explains for Ollama.
- **Packaged Chat’s own jobs** wait until its server listens, as [The workflow routes](#the-workflow-routes) explains.

Each token is good for one Chat server, and never works on the next.

In `make dev` and `make eval`, the agent runs apart from Sage, so Sage does not check.

### The Chat screen’s requests

In a packaged app, the web view never connects to the Chat port. When a server hangs and then exits, WebKit can send the waiting request again by itself, to whatever program holds the port by then. That request carries your message, and the page can’t stop it.

So the page hands each request to Sage, and `src/chat_relay.zig` sends it:

1. The page calls `chat.request` with an id, the method, the path, the headers, and the body.
2. Sage checks that it is unlocked and that its own Chat server holds the port.
3. A worker thread connects, and checks the port again after it connects. A connection that is open can’t move to another program.
4. The worker adds the token and sends the request once. If the server goes away, the request fails, and Sage never sends it again.
5. The answer goes to the page as window events: `chat:response` with the status and headers, `chat:data` for each part of the body, and `chat:end`. Each `chat:data` event stays under 8 KiB, the size the Native SDK sets for an event.

`chat.requestCancel` stops a request by its id. Locking or quitting Sage stops them all, and text the page has not read is dropped. A page also stops them all when it loads, because a reload leaves the old page’s streams open.

Sage takes only `GET` and `POST`, only paths under `/eve/v1/`, and only the headers Chat uses. The page can’t set the token, name another route, or add a line to the request. At most 16 requests are open at once.

One bridge call holds at most 1 MiB. The Native SDK answers a larger call without saying which call it was, so the page would wait forever.

The page measures each request first and never sends one that is too large. [Streaming a turn](../agent/frontend.md#streaming-a-turn) explains what you see then.

eve’s client, through `gone-session.ts`, and the health check call the global `fetch`, so `frontend/src/lib/chat/chat-relay.ts` wraps it for one made-up address, `http://chat.sage.invalid`. The page’s `connect-src` names neither that address nor the Chat port, so a call that misses the wrapper goes nowhere.

`make dev` sends through the Vite proxy instead, and `chat.request` refuses there.

## The workflow routes

eve also serves its job runner and webhook routes under `/.well-known/workflow/` on the Chat port, and the Chat channel’s token check never sees them. `agent/agent/lib/workflow-guard.ts` puts the same token in front of that whole prefix:

- It checks every way Node.js passes a request to the server: plain requests, `Expect` requests, and upgrades.
- A missing or wrong token returns 401, and so does any request before Sage has written a token.
- Node.js loads it through `workflow-guard-preload.ts` before the server starts. A packaged app uses `--import`, and `eve dev` and the Chat servers that `make eval` starts use `NODE_OPTIONS`.

If the guard file is missing, a packaged Sage does not start Chat. Sage never runs `eve start`. If you run `eve start` by hand, it loads no guard, so its workflow routes answer without a token.

A packaged Chat runs most jobs in its own process. When Chat starts, the runner posts the jobs it picks up again to its own flow route, so the guard also adds the token to those calls. `eve dev` keeps its sessions in memory and has no job runner.

The guard follows these rules:

- It adds the token only on `127.0.0.1`, the one address Chat listens on. A call to `localhost` or `[::1]` goes out without it.
- It adds the token only for the port the runner posts to, read from `WORKFLOW_LOCAL_BASE_URL` or `PORT`. A call to any other port goes out without it.
- In a packaged app, it holds these calls until this process listens on that port, so they reach only Chat’s own server. If the port is taken, Chat exits and sends nothing.

Sage sets `WORKFLOW_LOCAL_BASE_URL` to `http://127.0.0.1:<port>` for a packaged Chat. With only `PORT` set, the runner would post to `localhost`. The guard cannot add the token to jobs that skip `fetch`, so it refuses to start while `WORKFLOW_NODE_HTTP` is on.

## Session files

eve keeps its own session files outside SQLite. [Chat storage](../agent/storage.md#eves-session-files) covers where they live, and [Encryption at rest](encryption.md#chat-workflow-files) covers how they are encrypted.
