# Eval suite internals

This page is for people changing the eval runner or the eval files. It maps each stage, eval file, and helper to its code.

To run the suite, start at [Evals](../../docs/evals/README.md). To write people, see `data/README.md` in the eval content, the private sage-evals repo.

## The runner

`make eval` runs `agent/scripts/eval/run.ts`, and so does `npm --prefix agent run sweep`. `run.ts` first refuses to run in an agent’s shell (`agent-guard.ts`), then parses the command line before anything else loads, so a bad option stops there with exit code 2. `runner.ts` holds the stages that [How a run works](../../docs/evals/runs.md#what-a-run-does) describes.

These modules in `agent/scripts/eval/` do each stage, in order:

1. `cli.ts`: reads the options. `--resume` and `--compare` take a sweep id, never a path, and can’t be used together.
2. `env.ts`: loads `agent/.env`, then `agent/.env.local`, without replacing values the shell set.
3. `sweep.ts`: reads the sweep file, applies the model lists from the environment, expands the setups, and makes the sweep id.
4. `people.ts`: loads and checks the people, and picks the ones the sweep covers (`selectPeople`). It adds `new-user` when a covered person has an `alsoEmpty` item.
5. `plan.ts`: maps `tests` to eval ids and counts Sage starts, Chat servers, and model loads. `facts` and `openers` share one grade pass, so each reply is graded once. `memory` maps to `person/memory`, and `chatRounds` orders each group’s Chat servers: the `about: none` setups, then the `about: all` ones.
6. `overlay.ts`: builds `agent/.eval-roots/run-<pid>/<prompt>/` for each Chat prompt, and the stub `_target`.
7. `eve.ts`: starts `eve dev` on a root and waits for its health check.
8. `ollama.ts`: gets the pinned Ollama, checks each model with `/api/show`, and later pulls the missing ones.
9. `estimate.ts`: prints the hours and dollars, with prices from `cloud.ts`.
10. `judge-check.ts`: runs the judge check before anything is pulled, built, or seeded. A test in `runner.test.ts` keeps it in that place.
11. `sage.ts`: builds Sage once for each memory value, with `native build -Dinstall-prefix=zig-out/eval-mem<0|1>-<pid> -Dautomation=true -Dmemory=<false|true>`.
12. `unit.ts`: runs one unit for each memory value, Dream snapshot, and person, as [A unit](#a-unit) explains.
13. `report.ts` and `collect.ts`: read the rows the passes recorded and write the setup reports, the details files, and the sweep summary.

On the way out, the runner stops every process it started and deletes its two Sage builds and its app roots. It leaves `agent/evals/.runs/<sweep id>/` behind, so you can read the logs after a failure.

### A unit

A unit is one person under one Dream snapshot. `unit.ts`:

1. Lists the evals each pass would run (`eve eval <ids> --list --json`), and skips the unit when none match.
2. Makes a data directory with `prepareDataDir`, and restores the Dream snapshot when `dream.ts` finds one.
3. Starts Sage with `sageEnv`. It keeps `HOME` and `PATH`, drops every `SAGE_`, `NATIVE_SDK_`, and credential variable, and sets only what Sage needs.
   - It sets `SAGE_EVAL_HIDE_WINDOW`, so Sage starts with no window on screen and no Dock icon.
   - `withoutSageOnly` in `env.ts` keeps `SAGE_EVAL_DREAM_PROMPTS`, `SAGE_EVAL_OLLAMA_PORT`, and `SAGE_EVAL_HIDE_WINDOW` away from every other process.
4. On a cache miss, runs `agent/scripts/seed-dataset.ts`, then saves the snapshot. A person with past chats (`seedsInStages`) is seeded in two stages, with `rewriteChatTimes` from `chat-times.ts` run on `app.db` between them. When `restoreUnfinished` finds the journal of a Dream run that did not finish for the key, only the `dream` stage runs.
5. Runs the person pass, with `SAGE_EVAL_DREAM_KEY` for the grade caches of Dream accuracy and the memory test.
6. Starts a Chat server for each round of `chatRounds` with `startEveServer`. For each setup, it warms the chat model and runs the chat pass inside `measureMemory`, then submits the grade pass to the pool in `passes.ts`. With memory on, it starts the recall proxy first and gives the chat pass its log as `SAGE_EVAL_RECALL_LOG`.
7. Before the first `about: all` round, adds every About you suggestion with `pinAllSuggestions` from `about.ts`, unless no setup of those rounds is left to chat.
8. Stops Sage and copies its log and manifest next to the reports. When Dream started and did not finish, `saveUnfinished` keeps the journal for the next run.

### Resuming

`resume.ts` holds what `--resume` needs:

- `plan.json` records the sweep file’s name, `sweepHash`, the setup ids, the people, and the time already spent (`priorMs`). A dry run writes none.
- `checkResume` throws a `ResumeError`, which exits with code 2, when the hash, the setups, or the people differ.
- A `Step` is `judge-check`, `person`, `chat`, or `grade`. `markDone` writes `done/<kind>/.../<name>.json`, and nothing marks a pass that crashed or was stopped.
- `resetStep` deletes what an unfinished step left before it runs again. A chat step also takes the grades of the same setup and person, because the grade eval would read stale rows.
- `pendingWork` says what a unit has left. With only grading left, `runGradeOnly` runs with no Sage, from the manifest `runWithSage` saved.
- `stepsCutShortByPlanLimit` finds the finished steps that the Claude plan’s usage limit cut short.
  - It looks for a check “not graded: Claude usage limit” in a pass’s results, or a conversation that the simulated user ended at the limit. A chat step brings its grade step.
  - `openRun` counts them as left, and the runner resets them after you confirm, so a resume you turn down deletes nothing.
  - `runRounds` in `runner.ts` resets them too, once it has waited for the limit to reset.

### Sweeps with no Sage

`calibration` and `head-to-head` need no Sage, Ollama, or build.

`runStandaloneSweep` in `runner.ts` reads their inputs first, so a missing sample or an unfinished sweep stops the run before anything starts. Then it starts the stub target, prints an estimate (`standalone.ts`), and asks. `head-to-head` runs the judge check next, and `calibration` skips it.

Last, it runs one grade pass, and `calibration-run.ts` or `head-to-head-run.ts` turns the rows into the report.

### The other modules

- `passes.ts`: each pass’s environment and `eve eval` arguments, and the grade pool. Chat and person evals run one at a time, and grade evals four at a time in at most two processes.
- `recall-proxy.ts`: the proxy between a memory-on Chat server and Sage. It passes every request through and writes down each recall, as [What memory added](../../docs/evals/runs.md#what-memory-added) explains.
- `about.ts`: reads the About you suggestions from `app.db` read-only, adds them through the `memory.topicSave` bridge command in chunks of 60, and writes `about-pins.json`, as [Adding About you](../../docs/evals/runs.md#adding-about-you) explains.
- `calibration-sample.ts`: picks the replies to grade, the same way for the same seed. `npm --prefix agent run calibration-sample -- <sweep id>` runs it.
- `run-folders.ts`: deletes the builds and app roots that killed runs left, which it finds by the process id in the folder name
- `proc.ts`: starts child processes in their own process groups, so an interrupt can stop them, and writes their logs with secrets replaced
- `dream.ts`: the Dream cache key, the snapshots, the Dream prompt folder checks, and the seed script’s environment
- `memory-pressure.ts`: the swap and loaded-model samples behind `fits-in-memory`. The probes are passed in, so tests answer for them.
- `cloud-standin.ts`: the stand-in that answers like Ollama for a [cloud model](../../docs/evals/running.md#cloud-models). It runs inside the runner, listens on 127.0.0.1, sends a cloud model’s calls where `cloud` says through the ledger, and passes every other call to the pinned Ollama. Each call goes in `cloud-standin.log`, with no prompt or reply text.
- `cloud-standin-plan.ts`: how the stand-in turns a Chat or Dream call into one `claude -p` call on the Claude plan, with Chat’s tool calls written as JSON
- `test-fixtures.ts`: made-up people, temporary folders, and a fake `eve` command for the tests

## The eval files

Each file turns `case.yaml` references into eve evals. A pass runs the files its folder names:

- `person/`: `summaries`, `retrieval`, `dream-accuracy`, and `memory`
- `chat/`: `facts`, `openers`, and `conversations`. They send every turn with `sendTurn` and write transcript rows.
- `grade/`: `replies` and `conversations` read those rows and call the judge. `head-to-head` runs only in the `head-to-head` sweep.
- `judge-check/`: `dream`, `replies`, `conversations`, and `memory`, one eval for each labeled item. They take no person and no setup. `memory` exports nothing unless the sweep tests `memory`.
- `calibration/`: `agreement`, one eval for each reply you graded

`evals.config.ts` sets sequential runs, a ten-minute timeout, and the result recorder. It sets no judge model, because the judge runs through `lib/grader.ts`, where every call counts against the spending cap.

eve imports every `*.eval.ts` file before it filters them, for every pass. So each file must load cheaply and must not throw when its variables are missing. `lib/pass.ts` gives them that: a missing person or a person with no items exports one skipped placeholder, and a loading error becomes one eval that throws when selected.

Eval files never call `send` themselves. `sendTurn` in `lib/turn.ts` passes the `x-sage-*` headers on every send, because eve drops request headers between turns of one session, and a test in `lib/turn.test.ts` fails on a `.send(` call.

`lib/content.ts` finds the eval content: `SAGE_EVAL_CONTENT` when it is set, else `agent/evals/content/`. A test that reads the content passes `{ skip: skipWithoutContent() }`, and a test with its own fixtures clears `SAGE_EVAL_CONTENT` first.

## The helpers

`agent/evals/lib/` holds the code the eval files and scripts share.

**Contracts and data**

- `schema.ts`: the sweep file, setups and their ids, `case.yaml`, transcript rows, the judge’s output shapes, the report files, `CHECK_TIERS`, and the pass variables
- `dataset.ts`: loads people, their entries, and past chats, validates them, resolves `needs`, and reads the seed manifest
- `cache.ts`: the Dream cache key, including `dreamSourceFiles` and `seedSourceFiles`, and the snapshots
- `chat-events.ts`: saved Chat events written by hand, for seeded past chats and tests
- `models.ts`, `store.ts`, `sage.ts`, and `bridge.ts`: model names from the environment, entry summaries from SQLite, the local agent server, and bridge responses

**Sending Chat turns**

- `setup.ts` and `turn.ts`: the setup’s `x-sage-*` headers, and one timed turn that decides whether the turn works. With memory on, `sendTurn` also reads what memory added from the recall log.
- `chat-turn.ts` and `openers.ts`: fact questions and openers, including the `.empty` runs
- `conversations.ts` and `conversation-run.ts`: which conversations run, and playing one
- `simulated-user.ts`: the cloud model that plays the person. It never throws, and its spending goes through the same ledger.
- `transcripts.ts`: the transcript rows the chat pass writes and the grade pass reads

**Checks with no judge**

- `checks.ts` and `conversation-checks.ts`: which checks and rubric items apply to a reply or a conversation turn. The judge answers what these say and nothing else.
- `search-checks.ts`, `slips.ts`, and `tool-names.ts`: the search checks, the pattern slips, and which tool calls count as searches

**The judge**

- `grader.ts`: one structured call on the Claude plan or through AI Gateway, with the spending cap, the rubric hash (`rubricMaterial`), and “not graded” results
- `claude-cli.ts` and `claude-plan.ts`: the Claude plan backend, a language model that runs `claude -p` once per call, and the run’s usage-limit marker and process slots
- `rubric.ts`, `conversation-rubric.ts`, and `head-to-head-rubric.ts`: the words and layout of each kind of call
- `reply-grade.ts` and `conversation-grade.ts`: turn transcript rows into judge calls and record the answers
- `judge-context.ts`: a person’s fact sheet, journal, and past chats as text, the same for every call about that person
- `dream-judge-input.ts`, `dream-accuracy.ts`, and `dream-grade-cache.ts`: the Dream-source call, reading what Dream wrote, and the grade cache
- `judge-check.ts`, `judge-check-conversations.ts`, and `judge-check-memory.ts`: grading the labeled items and naming each miss
- `calibration.ts`, `head-to-head.ts`, and `sweep-source.ts`: the agreement math, the pairwise comparison, and reading a finished sweep back
- `ledger.ts` and `prices.ts`: the spending ledger, and prices from AI Gateway’s public catalog
- `cloud-models.ts`: the cloud models a sweep may name for Chat and Dream, and the AI Gateway ids that price them

**Memory**

- `memory-store.ts`: reads topics, their other names, how many sources mention each, page lines, and About you from `app.db`, read-only and through `plain()`. It copies the core’s rules for pages and recall, and a test checks them against `src/topics.zig` and `src/recall.zig`.
- `memory-eval.ts`: the memory test’s items, its answer keys from `facts` and `cast`, the recall requests, and the grade cache. Everything that touches Sage or the judge is passed in, so tests use fakes.
- `memory-rubric.ts`: the words and layout of the three memory calls, `MEMORY_RUBRICS`
- `memory-fixtures.ts`: a temporary `app.db` with the memory tables, built from `src/schema/`, for tests

**Recording**

- `record.ts` and `recorder.ts`: how eval files write results, and the eve reporter that appends them, as [The results convention](#the-results-convention) explains
- `details.ts`: the side files beside each results file (`*.turn-details.jsonl`, `*.judge-calls.jsonl`, and `*.prompt-parts.jsonl`), which `report.ts` joins into the details files, as [The results convention](#the-results-convention) explains
- `pass.ts` and `skip.ts`: the shared start-up, and a skipped placeholder
- `upload.ts`: which reports `make eval-upload` sends, and the question it asks. It also holds the Blob names and settings that `download.ts` and its script share.
- `download.ts`: which stored reports `make eval-download` saves, and how. The runner doesn’t use it: only `agent/scripts/download-eval-reports.ts` does.
- `sweep-fixtures.ts`: made-up finished sweeps and a fake judge for tests

The runner also uses scripts in `agent/scripts/`: `seed-dataset.ts`, `seed-chats.ts`, `automation.ts`, and `upload-eval-reports.ts`. `eval-cache.ts` prints a person’s Dream cache key, such as `node --experimental-strip-types agent/scripts/eval-cache.ts key --person sam-example --memory on`. It needs the Ollama on `127.0.0.1:11436` for model digests, or its key won’t match a run’s.

## The judge check

`judge-check.ts` in the runner runs the folder `judge-check`, so it picks up all four sets. To change what the check proves:

- Add an item to `judge-check/dream/planted.yaml`, which the judge must flag, or `clean.yaml`, which it must not. Give a planted item one wrong claim, so its labels are clear.
- Add a reply to `judge-check/replies/planted.yaml` or `clean.yaml`. Name a person and one of their openers, and list the checks the judge must fail in `expect.fails`. A clean item can also bound a rubric score, such as `right-help: { min: 4 }`.
- Add a conversation to `judge-check/conversations/planted.yaml` or `clean.yaml`, with `expect.fails` naming each check and its turn.
- Add an About you, topic page, or other topics item to a file in `judge-check/memory/`. Give it a `kind`, and list in `expect` the 1-based numbers the judge must flag. `lib/judge-check-memory.ts` has the format, and refuses a number past the end of its list.

A test resolves every shipped item against the real people, and fails when an opener is gone or a label names a check that does not apply. The check never uses the grade cache, because the judge is what it tests.

## The pass variables

The runner sets these for each `eve eval` process (`buildPassEnv` in `passes.ts`), and `readPassEnv` in `lib/schema.ts` reads them without throwing.

| Variable | What it holds |
| --- | --- |
| `SAGE_EVAL_SWEEP_FILE` | The resolved sweep as JSON |
| `SAGE_EVAL_SETUP_ID` | The setup this pass tests |
| `SAGE_EVAL_SWEEP_ID` | The sweep id, which tags the judge’s gateway calls |
| `SAGE_EVAL_PERSON` | The person this pass is about |
| `SAGE_EVAL_RUN_DIR` | The run folder, which holds the ledger |
| `SAGE_EVAL_RESULTS` | Where the recorder appends each finished eval |
| `SAGE_EVAL_TRANSCRIPTS` | The Chat transcripts: the chat pass appends, the grade pass reads |
| `SAGE_EVAL_MANIFEST` | The journal and chat ids the seed step wrote |
| `SAGE_EVAL_SEED_STAGE` | `all`, `content`, or `dream`, for the seed script only |
| `SAGE_EVAL_DREAM_KEY` | The person’s Dream snapshot key, for the person pass only |
| `SAGE_EVAL_RECALL_LOG` | The recall proxy’s log, for a memory-on chat pass only |
| `SAGE_EVAL_DATA` | The folder that holds `people/` |
| `SAGE_DATA_DIR` | The throwaway data directory |
| `SAGE_DISCOVERY_FILE` | The throwaway `agent-server.json` |
| `SAGE_TODAY` | `2026-11-15` |
| `SAGE_CHAT_MODEL`, `SAGE_EMBED_MODEL`, `SAGE_SUMMARY_MODEL` | The setup’s models |
| `SAGE_REPO_ROOT` | The repo root |
| `EVE_EVAL_AUTH_TOKEN` | Sage’s token, for the chat pass only |
| `AI_GATEWAY_API_KEY`, `VERCEL_OIDC_TOKEN` | The judge’s credential on `cloud: gateway`, when set |

The judge check gets a smaller set from `buildJudgeCheckEnv`: no person, setup, manifest, transcripts, recall log, discovery file, or data directory, even if your shell set one.

With no `SAGE_EVAL_SWEEP_FILE`, a bare `eve eval` builds its setup from the environment: memory on, the shipped prompt, and `SAGE_CHAT_MODEL` or `OLLAMA_MODEL` for the chat model.

## The results convention

Eval files record results with `lib/record.ts` and nothing else, so the runner can read them:

- An eval’s `metadata` is `{ itemId, kind, person, repeat, setupId }`, and the item id reads `<person>/<kind>/<key>`. The key is a number for a fact question, summary, or retrieval query, and an id for an opener or conversation. [What a setup report holds](../../docs/evals/reports.md#what-a-setup-report-holds) lists the others.
- Each check is one `t.score` labeled `<tier>:<checkId>`. The tier is `hard`, `counted`, `rubric`, `slip`, `search`, or `memory`, or `soft` for a score with no check id. `CHECK_TIERS` in `schema.ts` lists them.
- A hard check gates, so one miss fails the eve eval. A counted check is soft with a bar of 1, and everything else is soft with no bar.
- A judge error is recorded with `notGraded: true` and never gates. A skip whose reason starts “not graded” counts the same way, and any other skip means “does not apply”.
- Checks of a Chat reply carry `turnIndex`, so the report puts them on the reply’s turn. A rubric item that does not apply has `notApplicable: true`.
- A judged check also holds `judgeModel`, `rubric`, `judgeCallId`, and `judgeCostUsd`, so the report counts each call’s cost once.
- `report.ts` turns the rows into items. A soft score whose id is not in `CHECK_TIERS` goes into the item’s `note`.
- The judge check, calibration, and head-to-head rows go to their own folders under `.runs/`, and no setup report holds them.
- A pass with a results file writes side files beside it (`details.ts`). `report.ts` joins them into one `<sweep id>__<setup id>__<person>.details.json` for each setup and person.
  - The chat pass writes `*.turn-details.jsonl`, one row for each Sage turn.
  - A pass that calls the judge or the simulated user writes `*.judge-calls.jsonl`, one row for each call, and `*.prompt-parts.jsonl`, each prompt part once per file.

To add a check, add its id to `CHECK_TIERS`, record it with `recordCheck`, add a test, and add an entry to `eval-dashboard/lib/reports/check-info.ts`.

## Unit tests

Every test runs without Ollama or a cloud key, as part of `make test`:

- `npm --prefix agent run test:evals` runs `lib/*.test.ts`.
- `npm --prefix agent run test:scripts` runs `agent/scripts/*.test.ts` and `agent/scripts/eval/*.test.ts`, including the dev-terminal auth hook’s tests.
- [The security tests](../../docs/security/testing.md#the-security-tests) include the ones that cover the runner.

`unit.test.ts` runs a whole unit against stand-ins for Sage and the seed step.
