# Sage

Sage is a private AI for emotional wellbeing on macOS. Talk through how you feel, and keep a journal it can read. Your entries and chats stay on your Mac, and you can encrypt both.

## Download

[Download Sage](https://github.com/wasimxyz/sage/releases/latest/download/Sage.dmg), open the disk image, and drag Sage to Applications. [talktosage.ai](https://talktosage.ai) has more about the app.

Sage needs a Mac with Apple silicon. The local AI inside it is built for macOS 14 and later, and dictation needs macOS 26.

## What Sage does

- **Journal**: write entries in a Markdown editor, and import or export them as Markdown files.
- **Chat**: talk with an agent that can read your journal and your earlier chats. It runs on local models, and you pick the model.
- **Dictation**: speak into an entry or a message. No audio is saved.
- **Search**: Chat finds entries by meaning, not only by matching words.
- **Dream**: a job you start that summarizes your entries and chats, and gives chats their titles.
- **Lock and encryption**: lock Sage with a password or Touch ID, and encrypt your entries and chats on disk.

## Run it from source

You need a Mac with Apple silicon, Xcode 26, and Node.js 24. From the root of the repo:

```sh
npm install -g "@native-sdk/cli@$(cat .native-sdk-version)"
make setup
make dev
```

`make dev` opens a dev app with a journal of its own. Don’t run `zig-out/bin/Sage` or the app `make package` builds to try a change, because both open your real journal. [Developing Sage](docs/development.md) covers sample data, tests, and packaging.

## What’s in the repo

Sage has three parts: a Zig core, a React frontend, and a Chat agent. The core is built on the Vercel [Native SDK](https://native-sdk.dev), a toolkit for desktop apps. The agent is built with [eve](https://eve.dev), a framework for AI agents.

- `src/`: the Zig core, which owns the window and the SQLite database
- `frontend/`: the React app, with the TipTap editor
- `agent/`: the eve agent behind Chat, which talks to Ollama, the program that runs the models
- `eval-dashboard/`: the Next.js app that shows how well models did in Sage’s tests
- `scripts/`: packaging, release, and sample data scripts
- `security-tests/`: tests for the token, origin, and packaging rules
- `assets/`: the app icon
- `docs/`: how Sage works

## Documentation

- [Developing Sage](docs/development.md): run, test, and package the app
- [Common changes](docs/common-changes.md): the steps for changes that touch several files
- [Architecture](docs/architecture.md): how the parts fit together
- [Security at a glance](docs/security/README.md): what Sage protects, and what leaves your Mac
- [All pages](docs/README.md)
