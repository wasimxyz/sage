# Fixing runner failures

This page lists the errors `make eval` prints and what to do about each, grouped by the part of a run they come from. [How a run works](runs.md) explains the stages, and [Reading reports](reports.md) covers a run that finished.

Search the page for the words of your error. “…” stands for a name or a number.

## The sweep file and the eval content

- **“No eval content at …”**: clone the eval content there, or set `SAGE_EVAL_CONTENT`, as [The eval content](running.md#the-eval-content) explains. Exit code 2.
- **“make eval controls the target URL; do not pass --url in ARGS.”**: remove `--url`. Exit code 2. The runner also refuses `--max-concurrency`, `--json`, `--junit`, and `--list`, and it names the option.
- **“No sweep file …” or “… is not a sweep name.”**: the first message lists the sweeps in `agent/evals/content/sweeps/`. A name uses lowercase letters, digits, and dashes.
- **“Invalid sweep file …”**: the lines below name the key and what is wrong with it.
- **“Thinking … is not supported yet.”**: use `on` or `off`. The agent turns thinking on or off and has no levels.
- **“The eval data has problems:”**: each line names a person and a problem, such as an entry dated after 2026-11-15, or a reference that matches no entry. Fix the person’s files, as `data/README.md` in the eval content explains.
- **“No person matches the sweep’s tags”** or **“No eval files match the tests”**: the sweep selects nothing. Check `tags` and `tests`. A test that names an eval file that does not exist yet is listed as “Eval files that do not exist yet”.
- **“No Chat prompt file …”**: a `prompts` value has no file. `baseline` always works, and any other name needs `agent/evals/content/prompts/<name>.md`.
- **“eve info failed in …” or “The root … is not ready:”**: a Chat prompt root did not load. The lines below say what eve reported, such as a missing tool or a build error.
- **“The sweep’s Dream prompts have problems:”**: each line names a `dreamPrompts` folder in `agent/evals/content/dream-prompts/` and what is wrong with it. Exit code 2.
  - It has no folder, holds none of `summary.md`, `chat-summary.md`, `chat-title.md`, `names.md`, `lines.md`, and `about.md`, or holds a file Dream does not read.
  - Or it holds a prompt file Sage will not use: an empty one, one that is not a regular file, or one of 64 KiB or more.
  - Sage would keep the built-in prompt for each of these, so the runner stops instead.

## The sign-in and the question before a run

- **“Claude Code is not signed in …”** or **“Claude Code is signed in with …, not a Claude plan …”**: run `claude auth login` in Terminal and choose your Claude account, or use `CLOUD=gateway`. Exit code 2.
- **“The judge and the simulated user run on your Claude plan (cloud: claude), but the claude CLI could not start …”**: install Claude Code, or use `CLOUD=gateway`. Exit code 2.
- **“No AI_GATEWAY_API_KEY or VERCEL_OIDC_TOKEN is set …”**: add a gateway key to `agent/.env.local`, or run on your Claude plan with `CLOUD=claude`. Exit code 2.
- **“The simulated user cannot run, and this sweep runs conversations: …”**: on AI Gateway, no provider is within the price limit, or the model has no price. Fix `simulatedUser.gateway` in the sweep file, or take conversations out of its `tests`. Exit code 2.
- **“Not a terminal, so there is nobody to ask. Pass --yes to run.”**: add `--yes` to `ARGS`. Exit code 2.

## Ollama and the models

- **“Port 11436 is already in use.”**: stop `make dev` or another eval, then run again.
- **“Ollama did not start on 127.0.0.1:11436.”**: the temporary server that checks and pulls models did not answer. Its log follows the message.
- **“Could not get the pinned Ollama build.”**: the download or checksum failed. The lines above say which step.
- **“Model problems:”**: each line names a model. A chat model with no tools, or a summary or embedding model that cannot do its job, stops the run. A model that is still missing after the pull is listed too.
- **“Could not pull … (ollama exit …).”**: a pull failed. Check the model name and your connection.
- **“Ollama is still answering on 127.0.0.1:11436 after Sage stopped.”**: another Ollama took the port. Stop it, then run again.

## The judge check

- **“The judge check missed”**: the judge let a planted failure through, or flagged a clean item. Exit code 1.
  - Each line gives the kind (`missed` or `false-alarm`), the check, the item, and what the judge did.
  - Fix the rubric or the item’s label in the eval content’s `judge-check/`, then run again. The sweep stopped before it pulled, built, or seeded anything.
- **“The judge could not be checked”**: an item of the judge check came back not graded, so the check proves nothing. Exit code 1.
  - The line names the item and the reason, such as “not graded: spending cap”, “not graded: Claude usage limit”, or a gateway error.
  - Check the sign-in or key, the plan’s limit, and your connection, then run again.

## Building and starting Sage and Chat

- **“native build failed for memory … (exit …). Log: …”**: the Sage build failed. The log is in `agent/evals/.runs/<sweep id>/logs/`.
- **“Sage did not write agent-server.json”**, **“Sage did not write its automation folder”**, **“Sage exited before it was ready.”**, or **“Sage automation did not become ready.”**: the throwaway app failed to start. The message ends with the tail of its log, and the full `.sage.log` is in the reports folder.
- **“Bridge … did not finish.”**: the app stopped answering bridge commands while seeding. The Sage log shows what it was doing last.
- **“The eval agent server did not report a port” or “did not answer /eve/v1/health”**: a Chat server failed to start. Its log follows the message.

## Seeding and Dream

- **“Seeding … failed”**: read `seed.log` in `agent/evals/.runs/<sweep id>/dream/<snapshot id>/<person>/`.
- **“Dream had nothing to process.”**: seeding saved no entries. Check that the person has `.md` entries.
- **“Dream did not finish before the timeout.”**: Dream gets 30 minutes, or 2.5 minutes for each entry and past chat when that is longer.
  - A slow or missing summary model is the usual cause. The Sage log shows progress lines.
  - What Dream wrote is kept, so run the sweep again with `--resume` and it [goes on from there](runs.md#the-dream-cache).
- **“Entry N summary is encrypted.”**: the eval read an encrypted row. Eval runs use a throwaway journal with encryption off, so something pointed the run at a real data directory.
- **Old results after you edit a person’s entries**: the Dream cache key covers the person’s entries, so editing them runs Dream again. If you suspect a bad snapshot, skip it once with `SAGE_EVAL_CACHE=0 make eval` or delete `agent/evals/.cache/`.

## Failed units and ungraded items

- **“not graded: spending cap”**: the sweep passed `spendingCapUsd`, so the rest went ungraded. Raise the cap and run again.
- **“not graded: Claude usage limit”**: a call reached your Claude plan’s usage limit, and the run stopped before the limit reset. Resume the sweep, and the steps the limit cut short run again. Or use `CLOUD=gateway`.
- **“not graded: judge error: …”**: the judge call failed, and the text after it is the message from Claude Code or the gateway. If every item says this, check the sign-in or gateway key and your connection. “Claude Code: Failed to authenticate …” means the sign-in expired, so run `claude auth login`.
- **“… crashed (exit …)”** or **“… failed: …”**: one unit failed. The sweep goes on, the runner lists these at the end, and it exits with code 1. The pass’s log is in `agent/evals/.runs/<sweep id>/`.

## Resuming, comparing, and calibrating

- **“Nothing to resume: … does not exist.”**: the id is not a folder in `agent/evals/.runs/` with a `plan.json`, and the message lists the runs there are. A dry run writes no plan, so it cannot be resumed. Exit code 2.
- **“The sweep changed since … started”**, **“The setups of … changed”**, or **“The people of … changed”**: the sweep file, model lists, setups, or people are not what the run started with, so a resume refuses it. Put them back, or start a new run, as [Resuming a sweep](running.md#resuming-a-sweep) explains. Exit code 2.
- **“… is a … sweep, and --sweep says …”**: leave `--sweep` out of a resume.
- **“head-to-head needs a finished sweep to compare.”**: pass `--compare <sweep id>` in `ARGS`, or set `compare` in the sweep file. Exit code 2.
- **“No finished sweep …”**: the sweep has no `<sweep id>.sweep.json` in `agent/evals/reports/`, so it did not finish or the id is wrong. Exit code 2.
- **“Sweep … has 1 setup that passed every hard check, and head-to-head needs at least 2.”**, or **“… share no item with a reply on both sides”**: there is nothing to compare. Exit code 2.
- **“No calibration sample in …”** or **“You have not graded any reply of …”**: make a sample, and grade it in the dashboard, as [Calibrating the judge](judge.md#calibrating-the-judge) explains. Exit code 2.
