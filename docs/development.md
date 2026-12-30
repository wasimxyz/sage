# Developing Sage

This page explains how to run Sage from source: what to install, which builds are safe to open, how to add sample data, and the commands you use most. Read it first, then [Architecture](architecture.md).

## What you need

- A Mac with Apple silicon. The pinned Ollama keeps only its arm64 code, so an Intel Mac gets no local AI.
- The macOS 26 SDK, which comes with Xcode 26. Dictation’s speech library needs it.
- Node.js 24
- The command line tool of the [Native SDK](https://native-sdk.dev), which builds the app, in the version `.native-sdk-version` names. CI installs that same version.

From the root of the repo, install the CLI:

```sh
npm install -g "@native-sdk/cli@$(cat .native-sdk-version)"
```

The first build downloads Zig 0.16 if it is not on your `PATH`. You don’t install Ollama, because Sage downloads a pinned copy and runs it itself.

Without the macOS 26 SDK, skip the speech library. Sage then has no mic, and `make package` and `make package-local` can’t finish. `MEMORY_FLAG` holds the build options that `make dev` passes on:

```sh
make dev MEMORY_FLAG="-Dmemory=false -Dspeech=false"
```

## Run the dev app

1. Run `make setup` to install the packages for the frontend, the agent, and the eval dashboard.
2. Run `make dev`. It starts the Chat agent, fetches Ollama into `third_party/ollama/`, and opens the app window.
3. Go through [first-launch setup](onboarding.md) in the window. Its Local AI step downloads the two models Sage needs, `qwen3.5:9b` and `nomic-embed-text`.

If a Chat agent is already running on port 2000, `make dev` uses it and leaves it running. Otherwise it stops the agent it started when you stop `make dev`.

If the agent can’t start, the Chat screen says why, and the journal still works.

## Add sample data

1. Go through setup once, and wait until Settings > Models and Settings > Dream show both models as downloaded. A journal with entries skips setup, so seeding first leaves you without them.
2. Quit Sage and stop `make dev`.
3. Run `make seed-dev`. It asks first, because it replaces the dev journal with the 25 sample entries in `scripts/seed`.
4. Run `make dev` again.

`make seed-dev CHATS=1` also runs Dream and holds five sample chats with the local model, which takes 15 to 35 minutes. [Sample data](sample-data.md) has the details, and how to reset the dev app.

## Which builds are safe to open

Your own journal belongs to the app id `com.wasimxyz.sage`. Any build with that id opens it, and moves it to the newest database version, which an older Sage can’t open.

| What you run | Journal it opens | Use it for |
| --- | --- | --- |
| `make dev` | The dev app’s | Everyday work |
| The app `make package-local` builds | Sage Local’s | Trying a change in a packaged app |
| The app that `make package`, `make package-archive`, or `zig build package` builds | **Your own** | Releases only |
| `zig-out/bin/Sage`, run by hand | **Your own** | Nothing. It also has no Chat, local AI, or dictation |

To run any other build by hand, set `SAGE_DATA_DIR` to a scratch folder first. Any build then opens the journal in that folder, with a Keychain item of its own.

The dev app, Sage Local, and your installed Sage can run side by side, because each has its own ports. [Builds](architecture.md#builds) lists the ids and ports, and [Sage Local](sage-local.md) covers the packaged test build.

## Commands

### Every day

| Command | What it does |
| --- | --- |
| `make setup` | Install the packages for the frontend, the agent, and the eval dashboard |
| `make dev` | Start the Chat agent, the pinned Ollama, and the dev app |
| `make seed-dev` | Replace the dev journal with the sample entries, dated up to this week. `CHATS=1` adds sample chats |
| `make reset-dev` | Delete the dev app’s journal, Keychain item, and local storage, so the next `make dev` opens setup |
| `make build` | Build the frontend and the release binary in `zig-out/bin/`. Running that binary opens [your own journal](#which-builds-are-safe-to-open) |

### Checks and tests

| Command | What it does |
| --- | --- |
| `make check` | Check for private keywords, the CLI version, and matching release versions, then run `native check` and the lint and type checks |
| `make test` | Run every test group at once, and the private keyword check |
| `make test-zig` | Run only the Zig tests |
| `make test-js` | Run every group but the Zig tests |
| `make test-frontend`, `make test-agent`, `make test-eval-dashboard`, `make test-scripts`, `make test-security` | Run one group, and see its output as it comes |
| `make precommit` | Run `make check`, `make test`, and `make package-local` |
| `make smoke-local` | Build Sage Local and check a copy of it on scratch journals, with no window. `CHAT=1` sends a message, and `DREAM=1` runs Dream |
| `make check-private-keywords` | Fail when a word from your `.private-keywords` file is in the repo or in a commit no remote has yet |

[Private keywords](../scripts/README.md#private-keywords) has the file’s format.

### Packaging

| Command | What it does |
| --- | --- |
| `make package-local` | Build Sage Local in `zig-out/local/Sage Local.app`. It takes `SAGE_MEMORY=true` |
| `make seed-local` | Replace Sage Local’s journal with a copy of the dev journal |
| `make package` | Build the real app with the Chat agent, Node.js, and Ollama inside. It opens your own journal, and it refuses `SAGE_MEMORY=true` |
| `make package-archive` | Build the real app, then the `.dmg` and the update `.zip`, as [Releasing Sage](release.md) explains |
| `make app-icon` | Draw the icon files in `assets/` again. It needs Google Chrome and Xcode 26 |
| `make screenshots` | Capture each screen in light and dark from a copy of the dev journal |

`make package` and `make package-local` install the agent without its development packages. Run `npm --prefix agent install` before the next `make check`.

### Evals

`make eval` runs made-up people through Dream and Chat and grades the replies with a cloud judge. It needs the private sage-evals content, so it can’t run from a fresh clone. [Running evals](evals/running.md) has its commands and costs, and [Eval dashboard](../eval-dashboard/README.md) shows the reports.

## Turn Memories on

[Memories](agent/memories.md) is an optional feature that you choose when you build Sage. It is off by default and in every release. To build with it on, put `SAGE_MEMORY=true` in front of `make dev`, `make build`, or `make package-local`.

Going back to a build with memory off deletes that app’s chats and memories, and keeps its entries. [Turning memory on](agent/memories.md#turning-memory-on) explains why.

## Before you push

1. Run `make check` and `make test`. A change to the docs alone can skip `make test`.
2. Run `make smoke-local` when the change touches packaging, launch, the lock, Chat’s server, or local AI. Quit Sage Local first.
3. Read each comment and docs line you changed once more, next to the code.

[Common changes](common-changes.md) has the steps for work that touches several files, such as a new bridge command.
