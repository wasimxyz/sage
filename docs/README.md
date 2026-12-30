# Sage documentation

These pages explain how Sage works and how to change it. The [README](../README.md) covers what Sage does and how to download it. Start with Developing Sage and Architecture, then read the pages for the area you are changing.

## Start here

- [Developing Sage](development.md): what to install, running the dev app, which builds are safe to open, and the commands
- [Architecture](architecture.md): the Zig core, the web view, the bridge, the builds and their ports, the data folder, threads, and Ollama
- [Common changes](common-changes.md): the steps for a bridge command, an encrypted field, a setting, and an Ollama or eve upgrade
- [Sample data](sample-data.md): seeding and resetting the dev app
- [Sage Local](sage-local.md): the packaged build for trying a change, and its smoke test

## The app

- [The journal](journal.md): the sidebar and the Journal tab, and writing, saving, importing, exporting, and searching entries
- [Dream](dream.md): the job that summarizes entries and chats, titles chats, and picks lines for topic pages and About you, and why it can miss an entry
- [Dictation](dictation.md): speaking into an entry or a Chat message, the speech engine, the microphone permission, and Tidy
- [Models](models.md): Settings > Models, recommended models, and the Ollama server Sage runs
- [First-launch setup](onboarding.md): the setup screens, the rows they save, and the reminders to protect your journal

## Chat and memory

- [Chat at a glance](agent/README.md): the three processes and how a question gets an answer
- [The eve app](agent/eve-app.md): the agent’s files, model selection, tools, how a search ranks, and configuration
- [The Chat frontend](agent/frontend.md): the Chat tab, the open chat, streaming, tool rows, and the model picker
- [Chat storage](agent/storage.md): the chat tables, saving and resuming, the message index, export, and deleting data
- [Memories](agent/memories.md): the optional memory build, topics and About you, and how your edits stay after Dream

## Security

- [Security at a glance](security/README.md): what Sage protects, what stays readable, what leaves this Mac, and where the code lives
- [The app lock](security/lock.md): the password, Touch ID, wrong guesses, automatic locking, and how dictation fits
- [Encryption at rest](security/encryption.md): what is encrypted, what stays readable, the data key, the key slots, and Chat workflow files
- [The Touch ID Keychain mirror](security/keychain.md): the Keychain copy of the data key
- [Recovery](security/recovery.md): the recovery key, a forgotten password, moving your journal to another Mac, and what to do when something breaks
- [Local agent server](security/agent-server.md): how Chat tools read the journal and how the Chat port checks the token
- [Testing the lock and encryption](security/testing.md): the unit suite, the security tests, and the automation server

## Releases and scripts

- [Releasing Sage](release.md): cutting a release, what the workflow does, a release with no free Mac on GitHub, and how installed copies update
- [Signing and notarization](signing.md): the secrets, the provisioning profiles, signing on your Mac, and what each signing script does
- [Scripts](../scripts/README.md): packaging the app, its icon, screenshots, uploading and downloading eval reports, and the private keyword check
- [Dictation voice test](../scripts/dictation-spike/README.md): the test that chose the speech engine, and its result

## Evals

- [Evals](evals/README.md): what `make eval` grades, the terms the eval pages use, and the rest of the eval pages
- [Running evals](evals/running.md): your first run, comparing two chat models, the sweep files, and the settings
- [How a run works](evals/runs.md): the runner’s stages, the throwaway Sage, and the Dream cache
- [Reading reports](evals/reports.md): the dashboard, the ranking, reading a failure, and every check
- [Fixing runner failures](evals/runner-failures.md): the errors the runner prints, and what to do about each
- [Grading Chat](evals/chat.md): openers, conversations, the simulated user, and the Chat checks
- [Grading Dream](evals/dream.md): Dream accuracy and comparing Dream prompts
- [Grading memory](evals/memory.md): Dream’s names, topic pages, and About you, recall, and About you in Chat
- [The cloud judge](evals/judge.md): the judge, the judge check, calibration, and head-to-head judging
- [Eval suite internals](../agent/evals/README.md): the runner’s modules, the eval files, and the shared helpers
- [Eval dashboard](../eval-dashboard/README.md): the Next.js app that ranks sweeps, opens reports, shows how far to trust the judge, and collects training data
- Eval fixtures: how to write a case, in `data/README.md` of the eval content, the private sage-evals repo

## Rules next to the code

Each code folder has an `AGENTS.md` with the rules for changing it: what must change together, which tests read which files, and what never to do. They are written for coding agents, and they help people too. The [root file](../AGENTS.md) holds the rules every change needs and lists the folders.
