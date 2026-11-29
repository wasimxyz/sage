# Running evals

This page explains how to run `make eval`: what you need, your first run, the commands and options, the sweep files, the settings, and how to resume or upload a run. [Evals](README.md) explains what the suite grades.

## What you need

- The eval content, as [The eval content](#the-eval-content) explains
- Node.js 24 and the Native SDK CLI, the same tools `make dev` uses
- Port 11436 free. The runner uses the pinned Ollama that `scripts/fetch-ollama.sh` downloads, on the port `make dev` uses, so stop `make dev` first.
- The models the sweep names. The shipped sweeps use `qwen3.5:9b` and `nomic-embed-text`, and the runner pulls any that are missing after you confirm.
- An AI Gateway credential for the judge, as [The cloud judge](judge.md) explains, and a network connection

## The eval content

The people, the Chat and Dream prompts, the judge-check items, the calibration grades, and the sweep files live in the private sage-evals repo. Sage doesn’t ship them. The runner reads them from `agent/evals/content/`, which git ignores:

```sh
git clone https://github.com/wasimxyz/sage-evals.git agent/evals/content
```

To share one copy across checkouts and worktrees, set `SAGE_EVAL_CONTENT` to its folder in `agent/.env.local`. The viewer reads the same variable from `eval-viewer/.env.local`.

- Without the content, `make eval` stops with exit code 2 and says where the content goes. Tests that read it skip, so `make test` still passes on a fresh clone and in CI.
- Each setup report records the content commit in `contentCommit`, next to Sage’s `gitCommit`. It is `unknown` when the folder is not a checkout of its own, and ends in `+dirty` when the checkout has changes.
- `agent/evals/lib/schema.ts` defines the `case.yaml` format. Change it and the content together, and name the content commit in the Sage pull request.

## Your first run

1. Clone the eval content into `agent/evals/content/`.
2. Run `make eval ARGS='--dry-run'`. It needs no gateway key and runs no models, and it shows the plan, the models to pull, and the estimate.
3. Add `AI_GATEWAY_API_KEY` to `agent/.env.local`.
4. Run `make eval SWEEP=smoke`. It grades only the Sam format template on one setup, for about $0.30, and its first run also runs Dream.
5. Read the report, as [Reading reports](reports.md) explains. Sam is a format template, so use the report to learn the format, not to judge quality.
6. Run `make eval`, then add your own people under `agent/evals/content/data/`, as `data/README.md` in the eval content explains.

## Running the suite

```sh
make eval ARGS='--dry-run'
make eval SWEEP=smoke
make eval
make eval ARGS='--tag example'
```

In an agent’s shell (`CLAUDECODE` is set), `make eval` prints “make eval is run by you, not by an agent.” and exits with code 2. That includes `--dry-run` and `--help`, and no option turns it off.

`SWEEP` picks a file from `agent/evals/content/sweeps/`, and the default is `default`. `ARGS` carries runner options and filters for `eve eval`:

- `--dry-run`: plans the sweep, checks the models, and prints the estimate. It runs no models, pulls nothing, builds no Sage, and skips [the judge check](judge.md#the-judge-check). It still downloads the pinned Ollama if you don’t have it.
- `--yes`: skips the “Continue? [y/N]” question. Without a terminal, the runner stops with exit code 2 unless you pass it.
- `--resume <sweep id>`: goes on with a sweep that stopped, as [Resuming a sweep](#resuming-a-sweep) explains
- `--compare <sweep id>`: names the finished sweep that `head-to-head` compares, or whose sample `calibration` uses
- `--tag <tag>` and `--exclude-tag <tag>`: run only, or skip, evals with this tag. Repeat them for more tags. An eval carries its person’s tags and its kind (`extraction`, `summaries`, `retrieval`, `dream-accuracy`, or `chat`), and an opener’s evals also carry `openers` and the opener’s own tags.
- `--timeout <ms>`: the time each eval gets, ten minutes by default
- `--strict`, `--verbose`, and `--skip-report`: passed to `eve eval` as they are
- `--help`: prints the usage

The runner sets `--url`, `--max-concurrency`, `--json`, `--junit`, and `--list` itself, and refuses them with exit code 2. Filters apply to every `eve eval` process, but they change neither the people the sweep covers nor the estimate.

## Sweep files

A sweep file lists the values to try, and the runner runs every combination as a setup.

### The shipped sweeps

- `default.yaml`: today’s models, with the `person`, `dream-accuracy`, `facts`, and `openers` tests, memory off and on. It sends no conversations.
- `smoke.yaml`: a check of the runner. One setup with memory on sends the Sam template’s openers and one three-turn conversation, so the simulated user runs end to end. Its cap is $3, and the judge check is most of its cost.
- `quick.yaml`: a check before you merge a prompt or tool change. It sends only the openers tagged `quick`, which cover every kind of check once, with the default chat model, the shipped prompt, and memory off. It takes about 18 minutes by the estimate and has a $5 cap.
- `screen.yaml`: the first look at Chat. It sends the openers tagged `screen` once each with memory off, for every chat model the file lists against two Chat prompts, `baseline` and `companion-v1`. Dream stays fixed, so the night compares Chat only.
- `dream.yaml`: compares summary models and Dream prompts, as [Comparing Dream prompts](dream.md#comparing-dream-prompts) explains. It runs only the person pass, with memory off and on.
- `deep.yaml`: the deep night. It runs the `person` and `conversations` tests three times each, with memory off and a $100 cap. Its `chatModels` and `prompts` are placeholders for the top two setups of the screen night.
- `deep-memory-on.yaml`: `deep.yaml` with memory on, for the next night, to see whether memory helps
- `calibration.yaml` and `head-to-head.yaml`: grade the judge against you, and compare the top setups of a finished sweep, as [The cloud judge](judge.md) explains. They run no Sage.

Before a deep night:

1. Fill in `chatModels` and `prompts` with the top two setups of the screen night.
2. Run `make eval SWEEP=dream` to fill the Dream cache for memory off and on.
3. Check the estimate. With two setups it is about 11 hours and $9 with Dream cached, and 15 hours from a cold cache, or 20 with memory on. The default timings run high, because a conversation counts at its `maxTurns`. If the estimate with real timings is over 10 hours, run the sweep once for each setup.

`long-history` is the person with about 300 entries, tagged `long`. Its first Dream run takes hours, so only the deep sweeps and `dream.yaml` include it, and the others list `excludeTags: [long]`.

### Keys

Every key is optional. An unknown key or a value of the wrong type stops the run with a message that names the file and the key.

| Key | Default | What it sets |
| --- | --- | --- |
| `summaryModels` | `[qwen3.5:9b]` | Dream’s summary and extraction models |
| `embedModels` | `[nomic-embed-text]` | Embedding models |
| `dreamPrompts` | `[baseline]` | Dream prompts. `baseline` is the built-in prompts, and any other value is a folder in `agent/evals/content/dream-prompts/`. |
| `prompts` | `[baseline]` | Chat prompts, as [Chat prompts](runs.md#chat-prompts) explains |
| `chatModels` | `[qwen3.5:9b]` | Chat models |
| `thinking` | `[off]` | `off` or `on`. The runner refuses levels such as `high`. |
| `contextLengths` | `[32768]` | Context lengths in tokens |
| `memory` | `[off]` | `off` or `on`, as [Memory off and on](runs.md#memory-off-and-on) explains |
| `repeats` | `1` | How many times each Chat question runs |
| `tests` | `[person, facts]` | `person` (extraction, summaries, retrieval), `dream-accuracy`, `facts`, `openers`, and `conversations`. `calibration` and `head-to-head` run alone. |
| `compare` | none | The finished sweep that `head-to-head` or `calibration` reads. `--compare` wins over it. |
| `compareTop` | `3` | How many top setups `head-to-head` compares: 2 or 3 |
| `tags` | `[]` | The people, openers, and conversations to cover. An item runs when its own tags or its person’s match, and no tags covers everything. |
| `excludeTags` | `[]` | People to leave out, with their `alsoEmpty` items. The estimate leaves them out too. |
| `judge` | `{ model: deepseek/deepseek-v4.1-flash }` | The judge model |
| `simulatedUser` | `deepseek/deepseek-v4.1-flash` | `{ model, providers, maxOutputPricePerM }`, as [The simulated user](chat.md#the-simulated-user) explains. The providers default to `[morph, deepinfra, runinfra, relace]`, and the price limit to `0.5` dollars per million output tokens. |
| `speedLimitSeconds` | `20` | The limit for the median first-word wait |
| `p90LimitSeconds` | `null` | A limit for the slowest 10%, or none |
| `maxSwapGrowthMB` | `512` | The most swap may grow while a setup generates |
| `maxToolCallsPerTurn` | `6` | The most tool calls in one turn before “no runaway searching” fails |
| `replyWords` | `[20, 180]` | The fewest and most words of a chat-length reply |
| `spendingCapUsd` | `50` | The most the sweep may spend on cloud calls |

A setup has a stable 10-character id that does not depend on key order. The runner loops over the values in this order: memory, summary model, embedding model, Dream prompt, person, Chat prompt, chat model, context length, and thinking. The outer values restart Sage, and the inner ones only change what Chat asks for.

## Environment

`make eval` and `make eval-upload` load `agent/.env`, then `agent/.env.local`. A variable already set in the shell keeps its value.

| Variable | Default | Role |
| --- | --- | --- |
| `SAGE_SUMMARY_MODELS`, `SAGE_EMBED_MODELS`, `SAGE_CHAT_MODELS` | the sweep file’s lists | Comma-separated lists that replace `summaryModels`, `embedModels`, and `chatModels` for one run. A leading `ollama/` is dropped. |
| `AI_GATEWAY_API_KEY` | none | AI Gateway key for the judge |
| `VERCEL_OIDC_TOKEN` | none | Short-lived AI Gateway credential from `vercel env pull` |
| `SAGE_EVAL_CONTENT` | `agent/evals/content/` | The eval content folder |
| `SAGE_EVAL_CACHE` | on (`0` skips) | Reuse a Dream snapshot when the inputs match |
| `SAGE_EVAL_CACHE_DIR` | `agent/evals/.cache/dream` | Folder that stores Dream snapshots |

For example, `SAGE_CHAT_MODELS=qwen3.5:9b,qwen3:14b make eval SWEEP=smoke` tries two chat models. The runner prints which lists it replaced.

The sweep file picks the models, so `make eval` ignores `OLLAMA_MODEL`, `OLLAMA_CONTEXT_WINDOW`, and `OLLAMA_BASE_URL`. The runner also pins `SAGE_TODAY` to 2026-11-15, later than every entry, so phrases such as “in June” read the same on every run. You can’t override it.

Sage gets only the values the runner sets for it. Any other `SAGE_` or `NATIVE_SDK_` variable in your shell is dropped, so a stray `SAGE_DATA_DIR` cannot point a run at your real journal. Every child process also loses any variable whose name looks like a credential, and only the `eve eval` processes get the gateway keys.

## The estimate and the spending cap

Before it asks, the runner prints an estimate with these lines:

- **Dream**: the runs the cache cannot answer, at 30 seconds per entry with memory off and 60 with memory on
- **Person checks**: extraction, summaries, retrieval, and Dream accuracy, which counts about 20 seconds per entry
- **Chat**: the time per reply from the newest report for that chat model, or 25 seconds with thinking off and 60 with it on. A conversation counts at its `maxTurns`, plus 5 seconds per turn for the simulated user.
- **Setup**: builds, Sage starts, Chat server starts, and model loads
- **Cloud**: the dollars for the judge and the simulated user, from AI Gateway’s public price list. A model with no listed price gets a default price, and the line says so.
- **Judge check**: the time and dollars of the check that starts the sweep

The estimate ignores filters in `ARGS`, so a filtered run costs less than it shows. When the estimate is over `spendingCapUsd`, the runner warns you before it asks.

Every cloud call reserves its estimated cost in `ledger.jsonl` in the run folder before it runs, and writes the real cost after. Past the cap, the call does not run, and the item is “not graded: spending cap”. At the end, the runner prints the real hours and dollars next to the estimate.

## Resuming a sweep

A sweep can run for hours, and Ctrl-C, a crash, or a closed lid can stop it. To go on with it:

```sh
make eval ARGS='--resume <sweep id>'
```

The sweep id is the name of a folder in `agent/evals/.runs/`. Leave `--sweep` out, because the run’s `plan.json` names its sweep file. The run keeps its id, its folder, and its ledger, so the cap and the hours count across sessions.

A resume skips every step that finished: the judge check, each person pass, and each setup’s chat and grade passes. A step that did not finish starts again from scratch, after the runner deletes what it left. When a setup’s replies were saved, only its grade pass runs again, and no Sage starts.

A resume stops with exit code 2 when the run has no `plan.json`, when the sweep changed, or when the setups or people are not the ones the run started with. The sweep’s hash covers the file, any model list set in the environment, and every default. `--dry-run` with `--resume` checks all of this and prints what finished.

Calibration and head-to-head runs take minutes, so run them again instead of resuming them.

## Uploading reports

After a run, `make eval` asks whether to upload `agent/evals/reports/` to a [Vercel Blob](https://vercel.com/docs/vercel-blob) store. The default is no. To upload reports from earlier runs:

```sh
make eval-upload
```

The command is safe to repeat. Each file is stored as `sage-evals/<filename>`, and a file whose name already exists is skipped.

Set `BLOB_READ_WRITE_TOKEN` in the shell, `agent/.env`, or `agent/.env.local`. A linked Vercel project can use `BLOB_STORE_ID` and `VERCEL_OIDC_TOKEN` instead. Reports are private unless you set `SAGE_EVAL_BLOB_ACCESS=public`.

The [eval viewer](../../eval-viewer/README.md) reads the uploaded reports.

## Unit tests

The unit tests need no Ollama and no cloud key, and `make test` runs them. Tests that read the eval content skip when it is missing.

- `npm --prefix agent run test:evals` runs the tests for `agent/evals/lib/`.
- `npm --prefix agent run test:scripts` runs the runner’s tests and the dev-terminal auth hook’s tests.
