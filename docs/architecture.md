# Architecture

This page explains how the parts of Sage fit together: the Zig core, the web view frontend, the bridge between them, the SQLite file, Ollama, and the eve agent. Read it before the feature pages listed in the [docs index](README.md).

## The app process

Sage is one Zig program. Its entry point is `src/main.zig`, which owns a native window through the Native SDK and runs an event loop. The window shows a React app in the system web view:

- Packaged builds load `frontend/dist` from the `zero://app` origin.
- Dev builds load the Vite server at `http://127.0.0.1:5173`.

A packaged build does not let the Vite origin load in the window or call the bridge.

## Builds

Three builds can run side by side, because each has its own app id, data folder, Keychain item, and ports:

| Build | Made by | App id | Chat port | Ollama port |
| --- | --- | --- | --- | --- |
| Dev | `make dev` | `com.wasimxyz.sage-dev` | 2000 | 11436 |
| Sage | `make package`, or a release | `com.wasimxyz.sage` | 2001 | 11435 |
| Sage Local | `make package-local` | `com.wasimxyz.sage-local` | 2002 | 11437 |

`make eval` and `make seed-dev` run like the dev build, on Ollama port 11436. A sweep that names a [cloud model](evals/running.md#cloud-models) points Sage at the runner’s stand-in on another port instead, through `SAGE_EVAL_OLLAMA_PORT`, which only an automation build reads. Sage never uses port 11434, where an Ollama you run yourself listens.

### The launch environment

`make dev`, `make seed-dev`, and `make eval` start Sage with variables that change what it trusts. `src/launch.zig` decides which builds follow these:

- **`NATIVE_SDK_MODE=dev`**: Sage uses the dev app id, loads the page `NATIVE_SDK_FRONTEND_URL` names, and lets the Vite origin call the bridge. It starts no Chat agent.
- **`SAGE_DATA_DIR`**: any build opens the journal in that folder. A development build also expects a Chat agent it did not start, as [Local agent server](security/agent-server.md#the-token) explains.
- **`SAGE_OLLAMA_PATH`** and **`SAGE_SPEECH_LIB_PATH`**: a development build runs the Ollama and loads the speech library they name. Every other build uses only the copies in its own app bundle.
- **`SAGE_DEV_EVE_WORKFLOW_DIR`**: in dev mode, a build that turns memory off deletes the Chat sessions in this folder. Every other build deletes only the ones in its own data folder.

A development build is a Debug or automation build that runs outside an app bundle. An app bundle follows none of these except `SAGE_DATA_DIR`, and always checks who calls the agent server.

Any other build outside a bundle, such as the one `make build` makes, stops at launch when `NATIVE_SDK_MODE` is `dev`. It would otherwise open your real journal. It also has no Chat, local AI, or dictation, because those come from the app bundle.

The `SAGE_EVAL_*` variables follow a rule of their own: only an automation build reads them, in a bundle or not.

## The bridge

The frontend reaches the Zig core through bridge commands. The frontend calls `window.zero.invoke(command, payload)`, and `src/main.zig` passes each call to its handler. Every command is declared twice: `app.json` lists the command and the origins that may call it, and `src/main.zig` registers the handler.

A failed command gives the page an error name, such as `Locked`, or a sentence, such as “Sage is locked.” `handlerErrorMessage` in `frontend/src/lib/handler-errors.ts` reads either one. Each page’s list says what its commands answer while Sage is locked.

### Large values

A save travels in 32 KiB chunks. The frontend sends one chunk at a time with its byte offset, and the core joins them. The core holds them in memory until the last one arrives, and drops them when Sage locks.

Reads come back in parts too:

- **An entry**: `journal.get` answers with up to 128 KiB of the body at a time.
- **An imported file**: `journal.readFile` answers with up to 8 KiB at a time.
- **A chat transcript**: it reads back by event index, as [Chat storage](agent/storage.md) explains.

### Where each command is listed

These pages list the commands of their feature under “Bridge commands”:

- [The journal](journal.md#bridge-commands): `journal.*`, `embeddings.*`, and `quit.saved`
- [Dream](dream.md#bridge-commands): `dream.*`
- [Dictation](dictation.md#bridge-commands): `dictation.*`
- [Models](models.md#bridge-commands): `ollama.*`, `settings.*`, and `system.hardware`
- [First-launch setup](onboarding.md#bridge-commands): `onboarding.*`
- [The Chat frontend](agent/frontend.md#bridge-commands): `chat.*` and `agent.instructions.*`
- [Chat storage](agent/storage.md#bridge-commands): `data.*`
- [Memories](agent/memories.md#bridge-commands): `memory.*`
- [The app lock](security/lock.md#bridge-commands): `lock.*`
- [Encryption at rest](security/encryption.md#bridge-commands): `encryption.*`

Three commands belong to no feature:

- `features.get`: which optional features the build has. It answers `{ memory }`, which is true in a memory build. While Sage is locked, it fails with `Locked`.
- `window.drag`: moves the window with the mouse. The page calls it when you press the mouse on an empty part of a title bar row. A double-click zooms the window instead.
- `window.alignTitlebar`: lines the traffic lights up with the page’s title bar row. It takes `{ height, leading }` in CSS pixels and answers `{ ok, fullscreen }`. The page calls it again after a resize or a change between light and dark, because macOS puts the lights back.

The two window commands answer while Sage is locked too. The code is `src/window.zig`.

## Storage

Journal entries, chats, and memories live in one SQLite file named `app.db`. The Native SDK RelationalStore opens it in the app data directory, `~/Library/Application Support/<app id>` for the build’s app id in [Builds](#builds). When `SAGE_DATA_DIR` is set, any build uses that folder instead.

### What opens the real journal

These have the id `com.wasimxyz.sage`, so they open the real journal unless `SAGE_DATA_DIR` is set:

- the app that `make package` makes
- the app that `zig build package` makes
- any `zig-out/bin/Sage` you run by hand, a Debug or automation build included

To try a change in a packaged app, use `make package-local`. Before you run `zig-out/bin/Sage` by hand, set `SAGE_DATA_DIR` to a scratch folder.

### The data folder

SQLite may also write `app.db-wal` and `app.db-shm` next to `app.db`. Migrations are append-only files under `src/schema/`. `src/journal.zig` owns every read and write through its `Store` type.

The data directory also holds five things that are not the journal:

- `.memory-feature-mode`: whether the last build had memory on
- `State/windows.zon`: the window’s size and position, which the Native SDK saves
- `agent-server.json`: the socket path and token, written only in `make dev`, `make seed-dev`, and `make eval`, and deleted on quit
- `eve/`: the packaged Chat working directory, including session files under `.eve/.workflow-data`
- `ollama/`: `serve.log`, the output of Sage’s Ollama server, replaced at each start, and `serve.pid`, the process id of the running server

**When you copy a journal, copy `.memory-feature-mode` along with `app.db`.** Without it, a build with memory off, which every release is, deletes the saved chats and memories at the first unlock, or at launch when the lock is off. [Memories](agent/memories.md#turning-memory-on) explains that reset.

Sage does not open a second SQLite file. `src/lock.zig`, `src/vault.zig`, and `src/keychain.zig` protect `app.db`, and [Security at a glance](security/README.md) covers them.

## Threads

Only the event loop thread touches SQLite. Work that waits on the network runs on worker threads. Each worker puts its result on a queue and wakes the loop thread, which writes the result.

Five queues exist: embeddings, Dream jobs, lock jobs, agent server jobs, and session-end jobs, which end the eve session of a deleted chat. Tidy, which cleans up dictated text, runs as a job on the embeddings queue.

The agent server listens on its own background thread and gives each connection its own task, so one slow client cannot hold up the rest. Each request becomes a job on the agent server queue, and the loop thread does the database work and writes the reply. [Local agent server](security/agent-server.md) covers its limits and timeouts.

The Chat screen’s requests to packaged Chat have a path of their own too. Each open request has a worker thread, up to 16 at once, which keeps what it reads and wakes the loop thread. The loop thread turns it into window events, as [The Chat screen’s requests](security/agent-server.md#the-chat-screens-requests) explains.

Dictation has a path of its own, not a job queue, because audio arrives continuously. The Native SDK’s audio thread fills a ring of about 60s.

One worker thread per session feeds the ring to the speech engine. The engine reports text from its own threads into a result queue, which wakes the loop thread, and the loop thread turns the results into window events. [Dictation](dictation.md#threads) covers each step.

## Searching

Chat searches entries and past chats by meaning and by words. The agent server turns each request into a job on the loop thread, as [Local agent server](security/agent-server.md) explains. Four steps answer it:

1. A worker embeds the query with Ollama, with the model’s query prefix.
2. The loop thread scores the stored vectors against it and ranks them. An entry has a summary vector and chunk vectors, and a chat message has one.
3. The same thread reads the text it searches, counts the query’s words in it, and scores each entry or message with BM25. An entry’s text is its title and body, and a message’s text is the one stored in its index row. Both are decrypted in memory when encryption is on.
4. `src/search.zig` merges the rankings with Reciprocal Rank Fusion, and the loop thread writes the answer.

If Ollama cannot embed the query, Sage skips step 2 and ranks by words alone, and the answer says `keywordOnly`.

Word search keeps nothing. Sage builds no keyword index, writes no table or file for it, and forgets the counts when the search ends. A search with a date range reads only the entries and messages inside it, so the scan stays as small as the question.

[Encryption at rest](security/encryption.md#searching-encrypted-entries) covers what the scan reads and how long it takes.

## Ollama

Ollama is the local model server that runs the models. Sage ships a pinned copy, starts it at launch on the Ollama port in [Builds](#builds), and stops it on quit. Sage uses it for these jobs:

- **Embeddings**: the embedding model turns entries, chat messages, summaries, and memories into vectors, so Chat can find them by meaning. Chat also matches the words of a query against the text itself, as [Searching](#searching) explains. The default is `nomic-embed-text`, Settings > Dream picks another, and `SAGE_EMBED_MODEL` wins over both.
- **Dream**: the summary model writes entry and chat summaries and chat titles, and in a memory build it reads the names and the lines for topic pages and About you. It thinks when the model can. The default is `qwen3.5:9b`, Settings > Dream picks another, and `SAGE_SUMMARY_MODEL` wins over both.
- **Tidy**: the Tidy model cleans up dictated or selected text through `POST /api/generate`, with thinking off. Settings > Dictation picks it. It waits behind Dream when the two share a model, because Ollama answers requests for one model in turn.
- **Chat**: the eve agent calls the chat model you pick. The Chat screen lists pulled chat models through `ollama.models`.
- **Model management**: Settings > Models downloads and deletes models, as [Models](models.md) explains.

Every Ollama call follows the same rules:

- Chat and Dream call the native `/api` routes: `POST /api/chat`, `POST /api/generate`, and `POST /api/embed`.
- Each call goes only to the Ollama that Sage started, as [Checking who holds the port](#checking-who-holds-the-port) explains.
- Sage skips any model Ollama marks as cloud-hosted (`remote_host` or `remote_model` in `/api/tags`), so every model runs on this Mac.
- Each call runs on a worker thread with a watchdog that closes the socket if the call runs past its timeout. Dream’s calls to the summary model have no time limit, so theirs closes the socket when Dream stops, as [Dream](dream.md#thinking-and-limits) explains. Its embedding calls keep a 2-minute limit and don’t watch for a stop.

The client is `src/ollama.zig`, the server process is `src/ollama_server.zig`, and Dream is in `src/dream.zig`, with its names, lines, and About you steps in `src/topics.zig`. [Dream](dream.md) covers what each Dream step sends.

### The bundled server

Sage starts the server at launch, before you unlock, and stops it on quit. Locking does not stop it, but it unloads the models, as [The app lock](security/lock.md#local-ai-and-the-lock) explains. Its details are:

- **Binary**: `Contents/Resources/ollama/ollama` in the app, with its libraries beside it.
  - Only a [development build](#the-launch-environment) runs the copy that `SAGE_OLLAMA_PATH` names. `make dev`, `make seed-dev`, and `make eval` set it to the pinned build in `third_party/ollama/`.
  - With no copy, Sage shows “Sage’s local AI files are missing. Reinstall Sage.”
- **Restart**: when the server exits, the next status check (`embeddings.status`, or `ollama.setupStatus` during setup) or start brings it back, at most once every 10s. The status checks run only while Sage is unlocked.
- **Leftover servers**: `ollama/serve.pid` names a server that a crashed Sage left running. Sage stops that server when it runs the same binary, then starts its own. After an update or a move the binary differs, so Sage stops it only when it is also called `ollama`, its Sage is gone, and it holds Sage’s port.
- **Port in use**: if another app holds the port, Sage sends it nothing. Starting local AI then shows “Port 11435 is in use by another app.” Sage Local names port 11437.
- **Environment**: the server starts with the same allowlist as Chat (`HOME`, `USER`, `LOGNAME`, `TMPDIR`, `LANG`, `LC_ALL`, `LC_CTYPE`, and `TZ`), plus `PATH=/usr/bin:/bin`, `OLLAMA_HOST=127.0.0.1:<port>`, `OLLAMA_NO_CLOUD=1`, and `OLLAMA_NOPRUNE=1`. It gets `OLLAMA_MODELS` only when Sage’s own environment sets it. No other `OLLAMA_*` setting reaches it.
- **Log**: `ollama/serve.log` in the data folder. Sage empties it at each start, and again at the first check after it passes 1 MB, so the cap is approximate. The last line appears in the “did not start in time” and “port in use” errors.

### Checking who holds the port

An answer on the port does not prove that Sage’s own server sent it. Another program can take the port before Sage starts, or after the server exits. So `connectLocal` in `src/ollama.zig` opens every connection in these steps:

1. It asks macOS whether the server Sage started is listening on `127.0.0.1` at the port. If not, the call fails as if local AI were not running.
2. It connects.
3. It asks again. If the answer is not the same process, it closes the connection before it sends anything.

Chat makes its own calls. Packaged Chat takes the same steps in `agent/agent/lib/local-ai.ts`, and asks Sage through [`GET /local-ai`](security/agent-server.md#routes). In `make dev` and `make eval`, Chat runs apart from Sage and does not check.

Only an automation build with `SAGE_EVAL_OLLAMA_PORT` set skips the check, because the eval runner answers on that port itself.

### Models folder and `~/.ollama`

The server uses Ollama’s default model folder, `~/.ollama/models`. Any Ollama you run yourself shares that folder, so a model pulled in either one shows up in both.

Delete in Settings > Models removes the model for every app that uses it. `OLLAMA_NOPRUNE=1` stops the server from cleaning up unused model files at startup, so it cannot delete a download that another server is still writing.

The rest of `~/.ollama` is shared too, including Ollama’s keys and `server.json`. If you moved your models with the Ollama app’s own setting, Sage’s server may not find them unless `OLLAMA_MODELS` is set. Sage has not tested that case.

A loaded model can keep the last prompt in memory until it unloads, about five minutes by default. The Ollama Mac app, when you run it, writes its log to `~/.ollama/logs/server.log`. Sage’s server writes to `serve.log` instead.

Ollama does not save Sage’s prompts as chats. Sage never writes to the Ollama Mac app’s own chat database.

## The eve agent

Chat adds a second process: an eve agent, a Node.js program in `agent/`, on the Chat port in [Builds](#builds). During `make dev` it runs as `eve dev`. A packaged app starts the built Chat server itself, with the Node.js bundled inside the app.

The agent calls the chat model through Ollama’s `/api/chat` and reads the journal through the local agent server in `src/agent_server.zig`. [Chat at a glance](agent/README.md) covers the feature, and [Local agent server](security/agent-server.md) covers how the server checks callers.

## Building

`make build` and `make dev` run this repo’s ejected `build.zig` through the Native SDK CLI. The build finds the CLI from `NATIVE_SDK_PATH` or `npm root -g`, and `-Dnative-sdk-path=...` overrides both. CI installs the version pinned in `.native-sdk-version`.

The first build downloads Zig 0.16 if it is not already on `PATH`. To call Zig directly, put the downloaded copy on `PATH` first:

```sh
export PATH="$HOME/.native/toolchains/zig-0.16.0:$PATH"
```

Dictation’s speech engine is Swift, so `build.zig` also compiles `src/speech/SageSpeech.swift` into `libSageSpeech.dylib` with `xcrun swiftc`, for macOS 26. Sage loads that library at run time and never links it, because the executable still runs on macOS 11.

Building it needs the macOS 26 SDK. [Scripts](../scripts/README.md#packaging) has the command that skips it on an older one. [Dictation](dictation.md#the-speech-library) explains how Sage finds it in dev and in a packaged app.

`scripts/fetch-ollama.sh` downloads the pinned Ollama archive, checks its SHA-256, and keeps an extracted copy in `third_party/ollama/`. `make dev`, `make seed-dev`, and `make eval` use that copy.

`make package` copies it into the app. [Scripts](../scripts/README.md#packaging) has the steps.
