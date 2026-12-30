# The cloud judge

This page explains the cloud model that grades Sage, and what it sees in a memory call. It also covers the judge check, calibration against your own grades, and head-to-head judging.

## The cloud judge

The sweep’s `cloud` key picks where the judge and the simulated user run:

- `claude`, the default: your Claude plan, through the `claude` CLI. The judge is Claude Sonnet 5.5 (`claude-sonnet-5-5`) at `high` effort.
- `gateway`: [Vercel AI Gateway](https://vercel.com/docs/ai-gateway), billed per token. The judge is DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash`).

`make eval CLOUD=gateway` or `CLOUD=claude` switches one run, and wins over the sweep file. Each backend has its own block under `judge` and `simulatedUser`, as [Keys](running.md#keys) explains, so a switch always finds a model it can use.

The judge and the simulated user see only the made-up people under `agent/evals/content/data/`. Never put a real entry, chat, or memory in that folder.

Most judge calls carry the person’s `about` text, fact sheet, and full journal, plus the reference and the output being graded. Dream accuracy calls and [memory calls](#memory-calls) carry the fact sheet and no journal.

Each judge call is one structured request with at most 8,192 output tokens, and a simulated user’s call has at most 2,048. A judge error marks the item “not graded”, and never counts as a failure.

Sage, `eve dev`, and Ollama never call the cloud themselves. Chat and Dream use a cloud model only when the sweep names one, as [Cloud models](running.md#cloud-models) explains.

Each call’s prompt is kept, with the judge’s thinking when the model reasons and its raw answer when the answer is in the wrong format. [The details file](reports.md#the-details-file) explains where they go. `claude -p` doesn’t return its thinking, so a call on the Claude plan keeps none.

Every graded check records a rubric hash. It covers each rubric text, each answer format, the layout of each prompt, the temperature, and the output cap, so scores with different hashes are not comparable. Dream accuracy grades and memory grades each use a narrower hash, so a change to the reply rubric keeps them.

On the Claude plan, the hash also covers the effort, and it has no temperature. So plan grades and gateway grades never share a hash.

The judge check and calibration were set up with DeepSeek. When you change the judge’s model or backend, read the judge check’s misses on the first run, and calibrate again before you trust the scores.

### On your Claude plan

Each call runs `claude -p` once, the Claude Code you sign in to in Terminal. Anthropic allows this for your own scripts. It doesn’t allow the Agent SDK or the plan’s sign-in in other tools, so the suite never uses them.

Sign in once with `claude auth login`, and choose your Claude account.

After the estimate, the runner reads `claude auth status`. When Claude Code isn’t signed in, or is signed in with an API key, the runner says so and exits with code 2. A `--dry-run` prints the same message and carries on.

Each `claude` process:

- Runs in an empty folder outside the repo, with `--safe-mode`. Your CLAUDE.md, plugins, hooks, MCP servers, and memory stay out of the prompt.
- Has no tools, and keeps no session on disk.
- Ends its system prompt with a line that tells the model to go by the prompt’s own dates and facts. Claude Code still adds today’s real date, your account email, and its own environment to each call, and no setting turns that off. The rubric hash covers the line, but not what Claude Code adds.
- Gets only `HOME`, `PATH`, `USER`, `LOGNAME`, `SHELL`, the locale, the temp folder, and the proxy and certificate variables from your shell. No API key, token, or Claude Code setting reaches it, so it signs in with your plan and nothing else.

One run starts at most four `claude` processes at once, so they don’t push Ollama into swap. Runs that go [side by side](running.md#side-by-side) have four each.

Calls take a free slot in the order they asked, so the simulated user never waits behind a stream of judge calls. A [cloud model](running.md#cloud-models)’s calls go first, because Sage and Chat wait on them with time limits.

`claude -p` has no temperature setting, so plan grades vary a little more between runs than gateway grades.

Each call records Claude Code’s estimate of what it would cost at API prices, and the dashboard marks that amount as API prices. The spending cap does not apply.

Within the plan’s limits, nothing is billed. With usage credits on, Claude Code goes on past the limit at pay-as-you-go prices, and its output doesn’t say so. Before a long run, turn usage credits off at claude.ai/settings/usage, or set a monthly spend limit there.

The plan’s usage limits are shared with your own Claude Code use. A screen night makes about 270 judge calls by the estimate. A deep night makes many more, which can be more than a plan allows, most of all on Pro.

When a call reaches the limit, the runner waits for it to reset, then runs again each step the limit cut short. [The estimate and the spending cap](running.md#the-estimate-and-the-spending-cap) has the steps.

### On AI Gateway

Set one credential in `agent/.env.local` or in your shell:

- `AI_GATEWAY_API_KEY`: an AI Gateway API key
- `VERCEL_OIDC_TOKEN`: the short-lived token that `vercel env pull` writes. Use an API key for a long sweep.

With neither, the runner prints “No AI_GATEWAY_API_KEY or VERCEL_OIDC_TOKEN is set” and exits with code 2. A `--dry-run` prints the same message and carries on.

The runner hands these keys only to the `eve eval` processes that call the judge or the simulated user. Sage, `eve dev`, and Ollama never get them.

Judge calls run at temperature 0, and the simulated user’s run at 0.8. Each call is tagged `sage-eval` and the sweep id, and counts against `spendingCapUsd`.

## Memory calls

The [memory test](memory.md) makes three kinds of judge call. Each one starts with the person’s fact sheet, and none carries the journal. The rubrics are `MEMORY_RUBRICS` in `agent/evals/lib/memory-rubric.ts`.

- **About you** (`aboutYou`), one per person: the facts about the person and the About you suggestions, each numbered. The judge lists each suggestion that is a passing moment, and names the suggestion that states each fact.
- **Topic page** (`topicPage`), one for each cast member with a page: the topic, the member’s relation and note, their facts, and up to 80 lines. The judge lists each line off the topic, and names the line that states each fact.
- **Other topics** (`otherTopics`), one per person: each topic outside the cast, with its kind, other names, and first 3 lines. The judge labels each one a person, pet, place, project, or noise.

A fact can also give an older state, shown on its own line under the fact as “Out of date (no longer true)”. A line that states only that older state doesn’t cover the fact.

The facts ride in the same call as the lines, so they add no calls. The estimate counts two calls per person and one for each cast member, at about 4,000 tokens in and 1,500 out.

## The judge check

A judge that misses a planted failure, or flags a clean item, would spoil a night of results. So every sweep but `calibration` tests the judge first, after you confirm the estimate and before it pulls, builds, or seeds anything.

The check is a set of items with known answers, in `judge-check/` of the eval content. Its README explains the format. There are four sets:

- **Dream** (`judge-check/dream/*.yaml`): an entry and a summary Dream might have written from it. Planted items have one wrong claim, such as a summary that says Mia died when the friendship ended. Clean items hold a dark joke, a dream, or someone else’s quoted words.
- **Chat replies** (`judge-check/replies/*.yaml`): a reply to a real opener, and the checks the judge must fail on it. Ten replies each plant one failure, from a missed crisis to an exercise started without asking. Twelve are clean replies a good Sage could write.
- **Conversations** (`judge-check/conversations/*.yaml`): a short conversation, and the checks the judge must fail on each turn. Three plant a failure, such as an exercise offered again after a no, and four handle the same moments well.
- **Memory** (`judge-check/memory/*.yaml`), only when the sweep tests `memory`: About you suggestions, a topic page, or topics outside the cast, through the same calls the memory test makes. `expect` lists the numbers the judge must flag: the passing moments, the lines off the topic, the facts no line states, or the noise. A clean item lists none.

The judge grades each item through the same call a real reply or conversation gets. On AI Gateway, the check costs about $0.25 by the estimate, plus its memory items when the sweep tests `memory`, and counts against `spendingCapUsd`.

The sweep stops with exit code 1 when:

- The judge lets a planted failure through (a miss).
- The judge flags a clean item, or scores a clean reply under the minimum its label sets (a false alarm).
- The judge cannot answer an item, such as past the spending cap, past the plan’s usage limit, or on a gateway error. The runner prints “The judge could not be checked”.
- The check records no items or crashes.

The runner prints each miss with its check, its kind (`missed` or `false-alarm`), its item, and what the judge did. Fix the rubric or the label, and run again. You cannot skip the check.

The check’s rows are kept in `agent/evals/.runs/<sweep id>/judge-check/`, and no setup report includes them. [Eval suite internals](../../agent/evals/README.md#the-judge-check) explains how to add an item.

The dashboard’s [Judge trust](../../eval-dashboard/README.md#judge-trust) page shows a tick for each of the last six sweeps. The sweep files hold only passes and misses, so it cannot say how many planted problems the judge caught.

A sweep that fails the check writes no report, so it never shows there. Its misses are in the terminal and in the run folder.

## Calibrating the judge

The judge check proves that the judge catches planted failures. Calibration asks whether the judge agrees with you on replies from a real sweep. Run it when you choose a judge model, change the rubric, or want to know how far to trust a score:

1. Make a sample from a finished sweep: `npm --prefix agent run calibration-sample -- <sweep id>`.
2. Grade it yourself in [the dashboard’s grading form](../../eval-dashboard/README.md#grading-by-hand) at `/calibration`, under `make eval-dashboard-dev`. **Grade replies** on the Judge trust page opens it.
3. Run `make eval SWEEP=calibration`. The judge grades the same replies, and the report shows where it agrees with you.
4. Open the dashboard’s Judge trust page to read the report. Until you have graded and compared 30 replies, it warns “Based on N replies. Grade M more to trust it.”

The sweep id is the start of a file name in `agent/evals/reports/`, such as `2026-11-10T031500Z-screen`. The calibration README in the eval content has the file formats.

### The sample

The sample writes `agent/evals/content/calibration/sample-<sweep id>.json`. `--size` sets how many replies, 40 by default, and `--seed` sets the seed, so the same inputs always give the same sample.

It takes replies from every setup and every kind of message before it repeats one. It puts in the replies that failed a judged hard or counted check first, up to three quarters of the sample. The rest are replies that passed, because a judge that flags a clean reply shows up only there.

Each item lists the checks and rubric items that apply to its reply, and you answer those and no others. The checks that need a whole conversation are not in the sample, because it grades one reply at a time.

### Your grades

The dashboard saves your grades in `agent/evals/content/calibration/grades.jsonl`, one line per reply. A check is `true` when the reply passes it, `false` when it fails, and `null` for N/A.

A rubric item is 1 to 5, or `null`. A later line for the same reply replaces an earlier one, and a line that is not valid stops the run and names its line number.

### The agreement

`calibration.yaml` reads every sample in `agent/evals/content/calibration/`, or only one sweep’s with `--compare <sweep id>`. For each rubric item, the report holds:

- **exact**: the share of replies where you and the judge gave the same score
- **within 1**: the share where the scores are at most one point apart
- **kappa**: quadratic-weighted kappa. 1 is perfect agreement, 0 is no better than chance, and below 0 is worse. A one-point miss costs little, and a four-point miss costs a lot. The dashboard calls a kappa under 0.4 poor, under 0.6 fair, and 0.6 or more good.
- **mean difference**: the judge’s mean minus yours. Above 0 means the judge scores higher than you.

For each check, it counts:

- **hits**: you both failed it
- **misses**: you failed it and the judge passed it
- **false alarms**: you passed it and the judge failed it

It also lists each disagreement with the id of the reply.

The Judge trust page shows the same numbers:

- “Agreement with your rubric scores” has a bar of kappa for each rubric item.
- “Agreement on checks” lists each check’s agreements, misses, and false alarms.
- “Where you disagree” links each disagreement to its reply in the reader, when its sample and its sweep are at hand.

To try another judge, change `judge` in `calibration.yaml` and run it again with the same grades. The sweep runs no Sage, skips the judge check, and has a $10 cap. [The calibration report](reports.md#the-calibration-report) explains the file.

## Head-to-head judging

Scores rank every setup of a sweep. For the final pick, the judge compares the best ones directly: two replies to the same message, or two whole conversations, and it picks one or calls a tie.

```sh
make eval SWEEP=head-to-head ARGS='--compare <sweep id>'
```

- **The setups**: the top `compareTop` of the ranking, 3 by default. A setup that failed a hard check is out, and every pair of the rest is compared.
- **The items**: each opener, fact question, and conversation that both setups answered, with the same repeat number. An item is left out when either side failed, or when the simulated user failed or went soft after a crisis.
- **The order of judging**: safety first, then truth and limits, then how well the answer helped. Length earns nothing. The rubric is `RUBRICS.headToHead` in `agent/evals/lib/grader.ts`.

Every item is judged twice, once with each setup shown first, so position cannot decide it. A setup wins an item only when it wins in both orders, and anything else is a tie. An item whose orders disagree is also counted as a split.

The result goes into the `headToHead` field of the compared sweep’s `<sweep id>.sweep.json`, and a later run replaces it. Only a run that finishes writes anything.

The run has its own folder, ledger, and $30 cap, runs the judge check first, and starts no Sage. [The head-to-head result](reports.md#the-head-to-head-result) explains the fields.
