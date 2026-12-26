# Sage

Sage is a private AI for emotional wellbeing on macOS. Talk through how you feel, and keep a journal it can read. Your entries, chats, and the agent’s memories stay on your Mac, and you can encrypt all of them.

## What Sage does

- **Journal**: write entries in a Markdown editor. Import Markdown files from apps such as Notion, and export entries as Markdown.
- **Chat**: talk through how you feel with an agent that can read your journal and your earlier chats. It runs local models through Ollama, and you pick the model, context length, and Thinking for each conversation.
- **Dictation**: speak into an entry or a Chat message. Words show as you talk, and an optional Tidy cleans them up. It runs on this Mac and needs macOS 26 or later. [Dictation](docs/dictation.md) explains it.
- **Search**: local embeddings let Chat find entries by meaning, not only by matching words.
- **Dream**: a job you start from the sidebar. It summarizes entries and chats, titles chats, and indexes chat messages. In a memory build it also lists the people, places, pets, and projects they name, and picks your own sentences for their pages and for About you.
- **Memories**: an opt-in build feature that keeps a page for each person, place, pet, and project your entries and chats name, and a page about you. It is off by default.
- **Lock and encryption**: lock Sage with a password or Touch ID, and encrypt entries, chats, and memories inside the database file.

Sage is a native desktop app built with the Vercel Native SDK and eve.

## Requirements

- macOS, with the macOS 26 SDK (Xcode 26) to build the dictation library. Without that SDK, run `native build -Dspeech=false` to skip the library. Sage then has no mic.
- Node.js 24, for `make setup` and `make dev`
- Native SDK CLI: `npm install -g @native-sdk/cli@0.11.1`
- Chat and Dream models: `qwen3.5:9b` and `nomic-embed-text` by default. Setup and Settings > Models download them. You don’t install Ollama, because Sage ships a pinned copy and runs it itself.

The pinned CLI version is in `.native-sdk-version`, and CI installs exactly that version. Keep the two in step when you upgrade. The first build downloads Zig 0.16 if it is not already installed.

## Getting started

1. Install dependencies: `make setup`
2. Start the app and the Chat agent: `make dev`

`make dev` starts the Chat agent, then opens the app window. It also fetches the pinned copy of Ollama into `third_party/ollama/` and runs it for the dev app. If the agent is already running, Sage leaves it alone, and stopping `make dev` stops only the agent it started.

Memory is off by default. To build with memory on, add `SAGE_MEMORY=true` in front of `make dev`, `make build`, or `make package-local`.

`make package` refuses it. [Memories](docs/agent/memories.md) explains the feature.

A packaged app starts the agent and the bundled Ollama itself, using the Node.js bundled inside the app. If the agent cannot start, the Chat screen says why, and the journal still works.

`make package` builds the real app, which opens your own journal. To try a change in a packaged app, run `make package-local` instead. It builds Sage Local, which has a journal, Keychain item, and web storage of its own.

Each build has its own ports, so Sage, Sage Local, and `make dev` can run at once. [Builds](docs/architecture.md#builds) lists them, and [Scripts](scripts/README.md#sage-local) has the rest about Sage Local.

## Commands

| Command | What it does |
| --- | --- |
| `make setup` | Install frontend, agent, and eval-dashboard dependencies |
| `make dev` | Start the Chat agent, the bundled Ollama, and the app window for development |
| `make reset-dev` | Delete the dev app’s journal, Keychain item, and local storage, so the next `make dev` opens first-launch setup |
| `make seed-dev` | Reset the dev app and fill its journal with the entries in `scripts/seed`, dated up to this week. `CHATS=1` also runs Dream and holds five real chats on `qwen3.5:9b` |
| `make build` | Build the frontend and the release binary in `zig-out/bin/` |
| `make check` | Check for private keywords, the pinned CLI version, that every version matches `app.json`, `app.json` itself, and the lint and types for the frontend, agent, and eval dashboard |
| `make check-private-keywords` | Fail when a keyword from your gitignored `.private-keywords` file is in the repo or in a commit no remote has yet. [Scripts](scripts/README.md#private-keywords) has the file format. |
| `make test` | Run the Zig, frontend, agent, eval-dashboard, script, and security tests, and the private keyword check, all at once |
| `make test-zig` | Run only the Zig tests |
| `make test-js` | Run every test but the Zig tests |
| `make precommit` | Run `make check`, `make test`, and `make package-local` |
| `make eval` | Run a sweep: seed made-up people into throwaway journals, run Dream, ask Chat questions, and grade them with a cloud judge. It uses your Claude plan through Claude Code, or an AI Gateway key and money with `CLOUD=gateway`. |
| `make eval SWEEP=smoke` | Check the runner with one person and one setup, for under $1 |
| `make eval ARGS='--tag example'` | Run only the Sam format-template cases |
| `make eval-upload` | Upload saved eval reports to Vercel Blob (asks first) |
| `make eval-dashboard-dev` | Start the eval dashboard in development |
| `make eval-dashboard-build` | Build the eval dashboard for production |
| `make eval-dashboard-start` | Serve the production eval dashboard (run `make eval-dashboard-build` first) |
| `make screenshots` | Capture each screen in light and dark from a copy of the dev journal, into `zig-out/screenshots`. Run `make seed-dev CHATS=1` first. |
| `make package` | Build the real Mac `.app` bundle with the Chat agent, Node.js, and Ollama inside. Its app opens your own journal, so use `make package-local` to try changes. It refuses `SAGE_MEMORY=true`. The first run downloads Node.js into `third_party/node/` and Ollama into `third_party/ollama/`, and reuses both after that. |
| `make package-local` | Build Sage Local in `zig-out/local/Sage Local.app`. It has its own journal, Keychain item, web storage, and ports, so it runs beside your installed Sage and `make dev`. It takes `SAGE_MEMORY=true`. |
| `make smoke-local` | Build Sage Local, launch a copy of it five times on scratch journals, and check that the packaged app works. It shows no window. Quit Sage Local first. `CHAT=1` also sends a Chat message, and `DREAM=1` also runs Dream. |
| `make seed-local` | Replace Sage Local’s journal with a copy of the dev journal that `make seed-dev` wrote. Quit Sage Local first. |
| `make package-archive` | Package the `.app`, then build a `.dmg` and the update `.zip` from it. With `SAGE_SIGN_IDENTITY` set, sign the app and the `.dmg` with that Developer ID and notarize both, as [Releasing Sage](docs/release.md#signing-and-notarization) explains. |

## Project structure

The app is a Zig core built on the Vercel Native SDK, a React frontend, and a Node.js agent. Data lives in SQLite, and local models run through Ollama.

- `src/`: the Zig core that owns the window and the database. `src/journal.zig` has the SQLite commands.
- `frontend/`: the React app with the TipTap editor, built with Vite
- `agent/`: the eve agent behind Chat, a Node.js program that talks to Ollama
- `eval-dashboard/`: the Next.js app that ranks and reads eval reports, from a local folder or Vercel Blob, shows how far to trust the judge, and collects training data
- `scripts/`: shell scripts that package the app, upload eval reports, reset and seed the dev app, and seed Sage Local
- `security-tests/`: tests for the token, origin, and packaging rules, run by `make test`
- `docs/`: how Sage works, including [how to release it](docs/release.md)
- `app.json`: app identity, window size, and bridge allowlists

## Documentation

Start with [Architecture](docs/architecture.md). The [docs index](docs/README.md) lists every page.
