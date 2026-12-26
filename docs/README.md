# Sage documentation

These pages explain how Sage works once you are past the [README](../README.md). Start with Architecture, then read the pages for the area you are changing.

## The app

- [Architecture](architecture.md): the Zig core, the web view, the bridge, the builds and their ports, SQLite, threads, Ollama, and the eve agent
- [The journal](journal.md): the sidebar and the Journal tab, and writing, saving, importing, exporting, and searching entries
- [Dream](dream.md): the job that summarizes entries and chats, titles chats, and writes topic pages and About you
- [Dictation](dictation.md): speaking into an entry or a Chat message, the speech engine, the microphone permission, and Tidy
- [Models](models.md): Settings > Models, recommended models, and the Ollama server Sage runs
- [First-launch setup](onboarding.md): the setup screens, the rows they save, and the reminders to protect your journal

## Chat and memory

- [Chat at a glance](agent/README.md): the three processes and how a question gets an answer
- [The eve app](agent/eve-app.md): the agent’s files, model selection, tools, and configuration
- [The Chat frontend](agent/frontend.md): the Chat tab, the open chat, streaming, tool rows, and the model picker
- [Chat storage](agent/storage.md): the chat tables, saving and resuming, the message index, export, and deleting data
- [Memories](agent/memories.md): the optional memory build, topics and About you, and how your edits stay after Dream

## Evals

- [Evals](evals/README.md): what `make eval` grades, the terms the eval pages use, and the rest of the eval pages
- [Running evals](evals/running.md): your first run, the commands, the sweep files, and the settings
- [How a run works](evals/runs.md): the runner’s stages, the throwaway Sage, and the Dream cache
- [Grading Chat](evals/chat.md): openers, conversations, the simulated user, and the Chat checks
- [Grading Dream](evals/dream.md): Dream accuracy and comparing Dream prompts
- [Grading memory](evals/memory.md): Dream’s names, topic pages, and About you, recall, and About you in Chat
- [The cloud judge](evals/judge.md): the judge, the judge check, calibration, and head-to-head judging
- [Reading reports](evals/reports.md): the report files, every check, the ranking, and fixing runner failures
- [Eval suite internals](../agent/evals/README.md): the runner’s modules, the eval files, and the shared helpers
- [Eval dashboard](../eval-dashboard/README.md): the Next.js app that ranks sweeps, opens reports, shows how far to trust the judge, and collects training data
- Eval fixtures: how to write a case, in `data/README.md` of the eval content, the private sage-evals repo

## Security

- [Security at a glance](security/README.md): what Sage protects, what stays readable, what leaves this Mac, and where the code lives
- [The app lock](security/lock.md): the password, Touch ID, wrong guesses, automatic locking, and how dictation fits
- [Encryption at rest](security/encryption.md): the data key, the key slots, the field format, and Chat workflow files
- [The Touch ID Keychain mirror](security/keychain.md): the Keychain copy of the data key
- [Recovery](security/recovery.md): the recovery key and what to do when something breaks
- [Local agent server](security/agent-server.md): how Chat tools read the journal and how the Chat port checks the token
- [Testing the lock and encryption](security/testing.md): the unit suite, the security tests, and the automation server

## Building and scripts

- [Scripts](../scripts/README.md): packaging the app, Sage Local and its smoke test, resetting and seeding the dev app, screenshots, uploading and downloading eval reports, and the private keyword check
- [Releasing Sage](release.md): the update key, cutting a release, and how installed copies update
- [Dictation voice test](../scripts/dictation-spike/README.md): the test that chose the speech engine, and its result
- [AGENTS.md](../AGENTS.md): rules for coding agents in this repo. The root file holds the rules every change needs, and the folders it lists have their own `AGENTS.md` next to the code.
