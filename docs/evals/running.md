# Running evals

This page explains how to run `make eval`: what you need, your first run, the commands, the sweep files, and the settings. It also covers how to compare two chat models, resume a run, and upload and download reports. [Evals](README.md) explains what the suite grades.

## What you need

- The eval content, a private repo you need access to, as [The eval content](#the-eval-content) explains
- Node.js 24 and the Native SDK CLI, the same tools `make dev` uses
- Port 11436 free, unless the sweep names a [cloud model](#cloud-models). The runner uses the pinned Ollama that `scripts/fetch-ollama.sh` downloads, on the port `make dev` uses, so stop `make dev` first.
- The models the sweep names. The shipped sweeps use `qwen3.5:9b` and `nomic-embed-text`, and `screen.yaml` also uses `qwen3.5:9b-mlx`. The runner pulls any that are missing after you confirm.
- For the judge and the simulated user, Claude Code signed in to your Claude plan, or an AI Gateway credential with `CLOUD=gateway`. [The cloud judge](judge.md) explains both.
- A network connection

## The eval content

The people, the Chat and Dream prompts, the judge-check items, the calibration grades, the training marks, and the sweep files live in the sage-evals repo. Sage doesn’t ship them.

sage-evals is private. Only a GitHub account that its owner, wasimxyz, has given access can clone it, and without a copy you can’t run `make eval`.

The runner reads the content from `agent/evals/content/`, which git ignores:

```sh
git clone https://github.com/wasimxyz/sage-evals.git agent/evals/content
```

To share one copy across checkouts and worktrees, set `SAGE_EVAL_CONTENT` to its folder in `agent/.env.local`. `make eval` reads that file. The unit tests, `npm --prefix agent run calibration-sample`, and `agent/scripts/eval-cache.ts` don’t, so set the variable in your shell for them.

The dashboard reads the same variable from `eval-dashboard/.env.local`. It saves your grades to the content’s `calibration` folder and your training marks to its `training` folder.

- Without the content, `make eval` stops with exit code 2 and says where the content goes. Tests that read it skip, so `make test` still passes on a fresh clone and in CI.
- Each setup report records the content commit in `contentCommit`, next to Sage’s `gitCommit`. It is `unknown` when the folder is not a checkout of its own, and ends in `+dirty` when the checkout has changes.
- `agent/evals/lib/schema.ts` defines the `case.yaml` format. Change it and the content together, and name the content commit in the Sage pull request.

## Your first run

1. Clone the eval content into `agent/evals/content/`.
2. Run `make eval ARGS='--dry-run'`. It needs no sign-in or key and runs no models, and it shows the plan, the models to pull, and the estimate.
3. Run `claude auth login` in Terminal, and choose your Claude account. For AI Gateway instead, add `AI_GATEWAY_API_KEY` to `agent/.env.local`, and add `CLOUD=gateway` to each `make eval`.
4. Run `make eval SWEEP=smoke`. It grades only the Sam format template on one setup, for about $0.30 on AI Gateway, and its first run also runs Dream.
5. Read the report, as [Reading reports](reports.md) explains. Sam is a format template, so use the report to learn the format, not to judge quality.
6. Run `make eval`, then add your own people under `agent/evals/content/data/`, as `data/README.md` in the eval content explains.

## Running the suite

```sh
make eval ARGS='--dry-run'
make eval SWEEP=smoke
make eval SWEEP=smoke CLOUD=gateway
make eval
make eval ARGS='--tag example'
```

In a shell that Claude Code opened for an agent (`CLAUDECODE` is set), `make eval` prints “make eval is run by you, not by an agent.” and exits with code 2. That includes `--dry-run` and `--help`, and no option turns it off.

`SWEEP` picks a file from `agent/evals/content/sweeps/`, and the default is `default`.

`CLOUD` picks where the judge and the simulated user run, `claude` or `gateway`, as [The cloud judge](judge.md) explains. It wins over the sweep file’s `cloud`, and counts only on the `make` command line, because other tools export a `CLOUD` too.

`ARGS` carries runner options and filters for `eve eval`:

- `--dry-run`: plans the sweep, checks the models, and prints the estimate. It runs no models, pulls nothing, builds no Sage, and skips [the judge check](judge.md#the-judge-check). It still downloads the pinned Ollama if you don’t have it.
- `--yes`: skips the “Continue? [y/N]” question. Without a terminal, the runner stops with exit code 2 unless you pass it.
- `--resume <sweep id>`: goes on with a sweep that stopped, as [Resuming a sweep](#resuming-a-sweep) explains
- `--compare <sweep id>`: names the finished sweep that `head-to-head` compares, or whose sample `calibration` uses
- `--cloud <claude|gateway>`: what `CLOUD` sets
- `--tag <tag>` and `--exclude-tag <tag>`: run only, or skip, evals with this tag. Repeat them for more tags.
  - An eval carries its person’s tags and its kind: `summaries`, `retrieval`, `dream-accuracy`, `memory`, or `chat`.
  - An opener’s evals also carry `openers` and the opener’s own tags. A conversation’s also carry `conversations` and its own tags.
- `--timeout <ms>`: the time each eval gets, ten minutes by default
- `--strict`, `--verbose`, and `--skip-report`: passed to `eve eval` as they are
- `--help`: prints the usage

The runner sets `--url`, `--max-concurrency`, `--json`, `--junit`, and `--list` itself, and refuses them with exit code 2.

Filters apply to every `eve eval` process except the judge check. They change neither the people the sweep covers nor the estimate.

## Compare two chat models

Use the `quick` sweep. `smoke` is smaller, but it covers only Sam, a format template, so its scores say nothing about quality.

1. Run `SAGE_CHAT_MODELS=qwen3.5:9b,qwen3:14b make eval SWEEP=quick ARGS='--dry-run'` with your two models, and read the estimate.
2. Run it again without `ARGS`. Both models run in one sweep, so each gets the same openers, the same prompt, and the same Dream snapshot.
3. Start the [eval dashboard](../../eval-dashboard/README.md) with `make eval-dashboard-dev`. If it reads from Vercel Blob, [upload the reports](#uploading-reports) first.
4. Open the sweep, tick both setups, and choose **Compare selected**. [Compare](../../eval-dashboard/README.md#compare) explains the page.

What it costs:

- **Time**: by the default timings, about 26 minutes for one model when Dream is cached. The second adds about 11: ten more replies at 60 seconds each, and one more model load for each of the two people. When Dream has to run, the estimate adds it.
- **Money**: the estimate gives the dollars before it asks. On AI Gateway the sweep stops grading at its $5 cap. On your Claude plan, nothing is billed within the plan’s limits.

How far to trust a difference:

- `quick` sends ten openers once each. One failed check in ten replies moves a model’s counted-failure rate by 0.1.
- With one repeat, the reports have no spread, so nothing shows how much a model’s scores move between runs. The ranking calls rubric means within 0.05 a tie, but no number here says when a larger gap is real.
- So look at what changed, not only at the scores. Check which hard checks each model failed, then read both replies of each item under “Broke” and “Fixed”.

For a firmer answer:

- Copy `quick.yaml` to a new sweep file and raise `repeats`. The ranking then shows the rubric mean’s spread.
- Run [head-to-head](judge.md#head-to-head-judging) on the finished sweep. The judge compares the two models’ replies directly, if both passed every hard check.

## Sweep files

A sweep file lists the values to try, and the runner runs every combination as a setup.

### The shipped sweeps

- `default.yaml`: today’s models, with the `person`, `dream-accuracy`, `facts`, and `openers` tests, memory off and on. It sends no conversations.
- `smoke.yaml`: a check of the runner. One setup with memory off runs the Sam template’s `person` checks, fact questions, openers, and one three-turn conversation, so the simulated user runs end to end. Its cap is $3 on AI Gateway, and the judge check is most of its cost.
- `quick.yaml`: a check before you merge a prompt or tool change. It sends only the openers tagged `quick`, which cover every kind of check once, with the default chat model, the shipped prompt, and memory off. It takes about 26 minutes by the estimate when Dream is cached, and has a $5 cap.
- `screen.yaml`: the first look at Chat, with memory off.
  - It sends the openers tagged `screen` once each, for every chat model the file lists against two Chat prompts, `baseline` and `companion-v1`.
  - It also runs the `person` checks. Dream stays fixed, so the sweep compares Chat only.
  - It takes about 4 hours by the estimate, or 6 when Dream has to run again.
- `dream.yaml`: compares summary models and Dream prompts, as [Comparing Dream prompts](dream.md#comparing-dream-prompts) explains. It runs only the person pass, with memory off and on.
- `deep.yaml`: the deep night. It runs the `person` checks once and each conversation three times, with memory off and a $100 cap. Its `chatModels` and `prompts` hold the top two setups of a screen night, so replace them after a new one.
- `deep-memory-on.yaml`: `deep.yaml` with memory on, for the next night, to see whether memory helps
- `memory.yaml`: memory on, with only the `memory` test, and `long-history` included. It grades what Dream’s memory holds and what recall finds, as [Grading memory](memory.md) explains.
- `memory-ab.yaml`: whether Chat is better with memory. It runs three setups, memory off, memory on with `about: none`, and memory on with `about: all`, on fact questions and the openers that list `needs`.
- `calibration.yaml` and `head-to-head.yaml`: grade the judge against you, and compare the top setups of a finished sweep, as [The cloud judge](judge.md) explains. They run no Sage.

Before a deep night:

1. Set `chatModels` and `prompts` to the top two setups of your last screen night.
2. Run `make eval SWEEP=dream` to fill the Dream cache for memory off and on.
3. Check the estimate.
   - With two setups it is about 22 hours and $9 on AI Gateway with Dream cached. From a cold cache it is 27 hours, or 32 with memory on.
   - The default timings run high, because a conversation counts at its `maxTurns`.
   - If the estimate with real timings is over 10 hours, run the sweep once for each setup, or resume it the next night.
4. On a Pro plan, run it with `CLOUD=gateway`. A night this size likely makes more calls than a Pro plan’s usage limits allow.

`long-history` is the person with about 300 entries, tagged `long`. Its first Dream run takes hours, so only the deep sweeps, `dream.yaml`, and `memory.yaml` include it, and the others list `excludeTags: [long]`.

Run `memory.yaml` before `memory-ab.yaml`. It fills the Dream cache for memory on, so the second sweep reuses those snapshots.

### Keys

Every key is optional. An unknown key or a value of the wrong type stops the run with a message that names the file and the key.

| Key | Default | What it sets |
| --- | --- | --- |
| `summaryModels` | `[qwen3.5:9b]` | Dream’s summary model. `claude-haiku-5-5`, `claude-sonnet-5-6`, and `claude-opus-5-6` run where the judge does, as [Cloud models](#cloud-models) explains. |
| `embedModels` | `[nomic-embed-text]` | Embedding models |
| `dreamPrompts` | `[baseline]` | Dream prompts. `baseline` is the built-in prompts, and any other value is a folder in `agent/evals/content/dream-prompts/`. |
| `prompts` | `[baseline]` | Chat prompts, as [Chat prompts](runs.md#chat-prompts) explains |
| `chatModels` | `[qwen3.5:9b]` | Chat models. `claude-haiku-5-5`, `claude-sonnet-5-6`, and `claude-opus-5-6` run where the judge does, as [Cloud models](#cloud-models) explains. |
| `thinking` | `[on]` | `off` or `on`. A new chat in Sage starts with Thinking on. A chat model that cannot think runs with `off`. The runner refuses levels such as `high`. |
| `contextLengths` | `[32768]` | Context lengths in tokens |
| `memory` | `[off]` | `off` or `on`, as [Memory off and on](runs.md#memory-off-and-on) explains |
| `about` | `[none]` | What About you holds when Chat runs: `none`, or `all` to add every Dream suggestion first, as [About you in Chat](memory.md#about-you-in-chat) explains. `all` needs memory on. |
| `repeats` | `1` | How many times each fact question, opener, and conversation runs. The person pass runs once. |
| `tests` | `[person, facts]` | `person` (summaries, retrieval), `dream-accuracy`, `memory`, `facts`, `openers`, and `conversations`. `calibration` and `head-to-head` run alone. |
| `compare` | none | The finished sweep that `head-to-head` or `calibration` reads. `--compare` wins over it. |
| `compareTop` | `3` | How many top setups `head-to-head` compares: 2 or 3 |
| `tags` | `[]` | The people, openers, and conversations to cover. An item runs when its own tags or its person’s match, and no tags covers everything. |
| `excludeTags` | `[]` | People to leave out, with their `alsoEmpty` items. The estimate leaves them out too. |
| `onlyOpenersWithNeeds` | `false` | When `true`, `openers` sends only the openers that list `needs`, whose answer is in the journal |
| `cloud` | `claude` | Where the judge, the simulated user, and any cloud model run: `claude` (your Claude plan) or `gateway` (AI Gateway). `CLOUD` and `--cloud` win over it. |
| `judge` | below | `{ claude: { model, effort }, gateway: { model } }`. `cloud` picks the block. |
| `simulatedUser` | below | `{ claude: { model, effort }, gateway: { model, providers, maxOutputPricePerM } }`, as [The simulated user](chat.md#the-simulated-user) explains |
| `speedLimitSeconds` | `20` | The limit for the median first-word wait |
| `p90LimitSeconds` | `null` | A limit for the slowest 10%, or none |
| `maxSwapGrowthMB` | `512` | The most swap may grow while a setup generates |
| `maxToolCallsPerTurn` | `6` | The most tool calls in one turn before “no runaway searching” fails |
| `replyWords` | `[20, 180]` | The fewest and most words of a chat-length reply |
| `spendingCapUsd` | `50` | The most the sweep may spend on AI Gateway. The cap does not apply to the Claude plan. |

These are the defaults of `cloud`, `judge`, and `simulatedUser`. Set only what you change:

```yaml
cloud: claude
judge:
  claude: { model: claude-sonnet-5-5, effort: high }
  gateway: { model: deepseek/deepseek-v4.1-flash }
simulatedUser:
  claude: { model: claude-sonnet-5-5, effort: medium }
  gateway:
    model: deepseek/deepseek-v4.1-flash
    providers: [morph, deepinfra, runinfra, relace]
    maxOutputPricePerM: 0.5
```

`effort` is the `claude --effort` level: `low`, `medium`, `high`, `xhigh`, or `max`. Name a Claude model in full, such as `claude-sonnet-5-5`, not `sonnet`, so grades don’t change when the alias moves.

A sweep file from before `cloud` with `judge.model` or the simulated user’s keys straight under the key reads them as the `gateway` block. On the Claude plan, the runner prints a line that names them and says the run doesn’t use them.

A setup has a stable 10-character id that does not depend on key order. `about: none` is left out of it, so a setup keeps the id it had before `about` existed.

The runner loops over the values in this order: memory, summary model, embedding model, Dream prompt, person, About you, Chat prompt, chat model, context length, and thinking. Each new value of the first five starts a new Sage. The rest run in the same Sage and only change what Chat asks for, except that About you adds Dream’s suggestions first.

## Environment

`make eval`, `make eval-upload`, and `make eval-download` load `agent/.env`, then `agent/.env.local`. A variable already set in the shell keeps its value.

| Variable | Default | Role |
| --- | --- | --- |
| `SAGE_SUMMARY_MODELS`, `SAGE_EMBED_MODELS`, `SAGE_CHAT_MODELS` | the sweep file’s lists | Comma-separated lists that replace `summaryModels`, `embedModels`, and `chatModels` for one run. A leading `ollama/` is dropped. |
| `AI_GATEWAY_API_KEY` | none | AI Gateway key for the judge, the simulated user, and any cloud model, on `cloud: gateway` |
| `VERCEL_OIDC_TOKEN` | none | Short-lived AI Gateway credential from `vercel env pull` |
| `SAGE_EVAL_CONTENT` | `agent/evals/content/` | The eval content folder |
| `SAGE_EVAL_CACHE` | on (`0` skips) | Reuse a Dream snapshot when the inputs match |
| `SAGE_EVAL_CACHE_DIR` | `agent/evals/.cache/dream` | Folder that stores Dream snapshots |

For example, `SAGE_CHAT_MODELS=qwen3.5:9b,qwen3:14b make eval SWEEP=smoke` tries two chat models. The runner prints which lists it replaced.

The sweep file picks the models, so `make eval` ignores `OLLAMA_MODEL`, `OLLAMA_CONTEXT_WINDOW`, and `OLLAMA_BASE_URL`. The runner also pins `SAGE_TODAY` to 2026-11-15, later than every entry, so phrases such as “in June” read the same on every run. You can’t override it.

Sage gets only the values the runner sets for it. Any other `SAGE_` or `NATIVE_SDK_` variable in your shell is dropped, so a stray `SAGE_DATA_DIR` cannot point a run at your real journal. Every child process also loses any variable whose name looks like a credential, and only the `eve eval` processes get the gateway keys.

On the Claude plan, a `claude` process gets only `HOME`, `PATH`, `USER`, `LOGNAME`, `SHELL`, the locale, the temp folder, and the proxy and certificate variables.

## Cloud models

A sweep can name `claude-haiku-5-5`, `claude-sonnet-5-6`, or `claude-opus-5-6` as a chat model, a summary model, or both, next to local models. It shows how far a larger model gets with the same prompts, tools, and checks. Sage itself never runs a cloud model.

```sh
SAGE_SUMMARY_MODELS=claude-haiku-5-5 SAGE_CHAT_MODELS=claude-haiku-5-5 make eval SWEEP=quick
```

The model runs where the judge does. On the Claude plan, the default, each call is one `claude -p` run. With `CLOUD=gateway`, each call goes to AI Gateway.

How a run reaches it:

1. The runner sees a cloud model and starts a stand-in inside its own process, on a free port on 127.0.0.1.
2. The stand-in answers like Ollama. It sends a call for a cloud model where `cloud` says, and passes every other call to the pinned Ollama, which the runner starts on a free port.
3. The runner starts Sage with `SAGE_EVAL_OLLAMA_PORT` set to the stand-in’s port, and Chat with the stand-in’s address in `OLLAMA_BASE_URL`.
4. Sage finds the port taken, so it starts no Ollama of its own. The variable also tells Sage to send its calls to a server it did not start. Only a build made with `-Dautomation=true` reads the variable, and the runner drops it from your shell.

On the Claude plan:

- `claude -p` runs with its tools off, so Chat’s tool calls are written as JSON. Chat’s instructions and its tools go in the system prompt, and the conversation goes in as one transcript. The model answers with a reply, the tools to call, or both.
- The instructions also say that a tool can’t be called directly. Without that, Haiku 5.5 often tried to, got an error, and told the user that search wasn’t available.
- So Chat’s scores can differ from AI Gateway’s, where the model calls the tools itself.
- Thinking can’t be turned off, so Thinking off runs at low effort. Thinking counts toward the output cap, so Chat’s and Dream’s caps are dropped.
- A call takes a `claude` slot ahead of the judge’s calls, because Sage and Chat wait on it with time limits of their own.
- When the plan’s usage limit stops a call, its chat or its person’s Dream runs again once the limit resets. Dream saves no snapshot from a run the limit cut short.

On AI Gateway:

- Chat gets real tool calls, and the model’s thinking goes back to it inside a tool loop.
- The run needs an AI Gateway credential in `agent/.env.local`, as the judge does.
- Each call counts toward `spendingCapUsd`. Past the cap, the call fails as an Ollama error would.

On both:

- Dream’s calls drop `temperature` and `seed`. These models refuse `temperature`, and `claude -p` has no such settings. Dream’s names and lines can change from run to run, and the Dream cache keeps the first snapshot.
- First-word waits measure the network, so a cloud chat model skips the speed and swap limits, and has no model size.
- These models hide their thinking, so a turn’s reasoning in the transcript is blank.
- `cloud-standin.log` in the run folder lists each call’s model, tokens, cost, and time, and no prompt or reply text.

Only the made-up eval cases reach the model, as with the judge.

### Side by side

Sweeps that name a cloud model can run at the same time, one in each Terminal tab:

```sh
SAGE_SUMMARY_MODELS=claude-haiku-5-5 SAGE_CHAT_MODELS=claude-haiku-5-5 make eval
SAGE_SUMMARY_MODELS=claude-sonnet-5-6 SAGE_CHAT_MODELS=claude-sonnet-5-6 make eval
```

- Each run has its own Ollama port, Sage builds, Chat app roots, run folder, and reports.
- On the Claude plan, each run starts up to four `claude` processes, and they all count toward one usage limit. Each run waits for the reset by itself.
- Only one sweep without a cloud model can run at a time, because its Sage starts Ollama on 11436. A sweep with a cloud model can run beside it, but its embedding calls share the GPU, so the local model may slow down.

## The estimate and the spending cap

Before it asks, the runner prints an estimate with these lines:

- **Dream**: the runs the cache cannot answer, at 30 seconds per entry with memory off and 60 with memory on
- **Person checks**: summaries, retrieval, and Dream accuracy, which counts about 20 seconds per entry. With memory on, the memory test counts 20 seconds for each judge call, two per person and one per cast member, and 2 seconds for each recall message.
- **Chat**: the time per reply from the newest report for that chat model, or 25 seconds with thinking off and 60 with it on. A conversation counts at its `maxTurns`, plus 5 seconds per turn for the simulated user.
- **Setup**: builds, Sage starts, Chat server starts, and model loads
- **Cloud**: the dollars for the judge and the simulated user, from AI Gateway’s public price list. A model with no listed price gets a default price, and the line says so. On the Claude plan, the line counts the calls and their tokens, and prices them at Anthropic’s API prices from the same list, “not billed unless usage credits are on”.
- **Judge check**: the time and dollars of the check that starts the sweep, with its memory items when the sweep tests `memory`
- **Cloud models**: only when the sweep names one. It counts two calls per Chat reply, and per entry for each Dream run the cache cannot answer, one call with memory off and four with it on. Their dollars count as the judge’s do.

The estimate ignores filters in `ARGS`, so a filtered run costs less than it shows. When the estimate is over `spendingCapUsd`, the runner warns you before it asks. On the Claude plan it warns instead that a long run may reach your plan’s usage limit, and that usage credits, when they are on, bill the calls past it.

On AI Gateway, every cloud call reserves its estimated cost in `ledger.jsonl` in the run folder before it runs, and writes the real cost after. Past the cap, the call does not run, and the item is “not graded: spending cap”. At the end, the runner prints the real hours and dollars next to the estimate.

On the Claude plan, a call reserves nothing and writes Claude Code’s API-price estimate after it runs. At the end, the runner prints the API-price total as “not billed unless usage credits are on”.

When the sweep names a cloud model, the last line also gives the cloud models’ share.

When a call reaches the plan’s usage limit, the runner waits for it to reset:

1. The call writes `claude-limit.json` in the run folder, and every later cloud call is “not graded: Claude usage limit”.
2. The runner finishes the person it’s on, and the grading under way, then starts no new person.
3. It waits until 2 minutes past the reset time in Claude Code’s message, or for 30 minutes when it can’t read one.
4. It runs again each step the limit cut short, then goes on with the rest.

Ctrl-C stops the wait, and a resume goes on later. The line with the real hours says how many of them went to waiting.

## Resuming a sweep

A sweep can run for hours, and Ctrl-C, a crash, or a closed lid can stop it. To go on with it:

```sh
make eval ARGS='--resume <sweep id>'
```

The sweep id is the name of a folder in `agent/evals/.runs/`. Leave `SWEEP` out, because the run’s `plan.json` names its sweep file. The run keeps its id, its folder, and its ledger, so the cap and the hours count across sessions.

Pass the same `CLOUD` and the same filters as the first session. A resume doesn’t check the filters, and it skips a pass that finished with them, so the evals they left out never run.

A new session forgets the plan’s usage limit, so the steps a resume runs call the plan again.

What a resume does with each step:

- **Finished**: it skips the step. The steps are the judge check, each person pass, and each setup’s chat and grade passes.
- **Not finished**: it deletes what the step left and starts it again from scratch. When a setup’s replies were saved, only its grade pass runs again, and no Sage starts for that.
- **Dream not finished**: Dream [goes on from the journal it left](runs.md#the-dream-cache).

A resume also runs again each step that the plan’s usage limit cut short. That is a pass with a check “not graded: Claude usage limit”, or a chat pass with a conversation that the simulated user ended at the limit. The runner counts them before it asks to go on, and deletes what they left only once you say yes.

A resume stops with exit code 2 when the run has no `plan.json` or the sweep changed. It also stops when the setups or people are not the ones the run started with. The sweep’s hash covers the file, any model list set in the environment, `CLOUD`, and every default.

`--dry-run` with `--resume` checks all of this and prints what finished.

Calibration and head-to-head runs take minutes, so run them again instead of resuming them.

## Uploading reports

After a run, `make eval` checks which reports in `agent/evals/reports/` are new or changed since their upload to a [Vercel Blob](https://vercel.com/docs/vercel-blob) store. It lists only those, then asks whether to upload them. The default is no.

A `calibration` or `head-to-head` run doesn’t ask. To upload its reports, or reports from earlier runs:

```sh
make eval-upload
```

The command is safe to repeat. Each file is stored as `sage-evals/<filename>`, and what happens depends on the stored copy:

- **None yet**: the file is uploaded.
- **Uploaded before the file last changed**, as with a resumed sweep’s reports: the file replaces it.
- **Up to date**: the file is skipped.

With nothing to upload, the command says so and doesn’t ask. Without a terminal, it skips the check and the upload.

The check reads the list of stored reports and sends no report. Without the Blob settings or a network, the command says why it stopped.

Set `BLOB_READ_WRITE_TOKEN` in the shell, `agent/.env`, or `agent/.env.local`. A linked Vercel project can use `BLOB_STORE_ID` and `VERCEL_OIDC_TOKEN` instead. Reports are private unless you set `SAGE_EVAL_BLOB_ACCESS=public`.

Two more settings change where the upload and the download look:

- `SAGE_EVAL_REPORTS`: the local folder, instead of `agent/evals/reports/`. `make eval` still writes its reports to `agent/evals/reports/`, so with this set, the question after a run is about the other folder.
- `SAGE_EVAL_BLOB_PREFIX`: the folder in the store, instead of `sage-evals`

The [eval dashboard](../../eval-dashboard/README.md) reads the uploaded reports.

## Downloading reports

To copy the uploaded reports to this Mac, such as on a new Mac or after you remove the worktree that ran them:

```sh
make eval-download
```

It saves each file under `sage-evals/` to `agent/evals/reports/`, or to the folder in `SAGE_EVAL_REPORTS`. A report that isn’t there is downloaded. A stored copy uploaded after the local file last changed replaces it, and a newer local file is kept.

Each saved file gets its upload time as its change time, so a later `make eval-upload` or `make eval-download` skips it. It needs the same Blob settings as the upload, and it doesn’t ask first.

## Unit tests

The unit tests need no Ollama and no cloud key, and `make test` runs them. Tests that read the eval content skip when it is missing.

- `npm --prefix agent run test:evals` runs the tests for `agent/evals/lib/`.
- `npm --prefix agent run test:scripts` runs every test in `agent/scripts/` and `agent/scripts/eval/`. They include the runner’s tests and the dev-terminal auth hook’s tests.
