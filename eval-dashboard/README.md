# Eval dashboard

This Next.js app shows the reports that `make eval` writes. It follows sweeps over time, ranks the setups of a sweep, and puts two setups side by side. It reads a conversation with the judge’s reasons, and shows what Dream wrote next to its source.

It also shows how far to trust the judge, lets you grade a sample of replies by hand, and collects replies for fine-tuning. [Reading reports](../docs/evals/reports.md) explains what each report holds.

The sidebar has four links and the four newest sweeps:

- **Sweeps**: the overview
- **Training data**: how many replies are marked
- **Judge trust**: how far to trust the judge
- **Grade by hand**: how many replies of the newest sample you graded, such as 12/40. It shows only under `make eval-dashboard-dev`.

The app follows your system’s light or dark setting. Press D to switch.

The button at the left of the top bar hides and shows the sidebar, and on a phone it opens it. The top bar also shows where you are, such as “Sweeps / Screen, Dec 1”.

## Where reports come from

The app reads reports from one of two places:

- **Vercel Blob**: when `BLOB_READ_WRITE_TOKEN` is set, or both `BLOB_STORE_ID` and `VERCEL_OIDC_TOKEN` are set. Use the same store as `make eval-upload`.
- **A local folder**: otherwise, `../agent/evals/reports`, or the folder in `SAGE_EVAL_REPORTS`

The app sorts files by their ending:

- **A run** is three files with the same run id: `<run id>.xml`, `<run id>.sage.log`, and `<run id>.manifest.json`. These are the old JUnit runs, and they still open.
- **A sweep** is one `<sweep id>.sweep.json` with the ranking, plus one `<sweep id>__<setup id>.report.json` for each setup.
- **A details file** is `<sweep id>__<setup id>__<person>.details.json`, one for each setup and person. It holds each Chat turn’s thinking and steps, and each judge call. A run without one shows its pages as before.
- **A calibration report** is `<run id>.calibration.json`. It holds how far the judge agrees with your grades. The run id is the calibration run’s own, not the sweep it sampled.

A sweep needs its `.sweep.json` to show up. A ranked setup with no report file still shows, with its setup id and no link.

The app reads the JSON on its own and does not import code from `agent/`. It reads `schemaVersion` 1.

A file with another version, or a field of the wrong type, shows an error where the report would be. Fields it does not know are ignored, and a field a report leaves out is filled in.

Your grades and your marks are not reports. They live in the eval content, as [Grading by hand](#grading-by-hand) and [Collecting training data](#collecting-training-data) explain.

## Pages

Most headings have a small “?” button. Hover or focus it for a short help text.

A page shows only what the reports hold. The sweep files, for example, do not say how many planted problems the judge caught.

### Overview

`/` opens on “Sweeps”. A sweep is one run of `make eval`, and each combination of models, prompts, and settings in it is a setup.

- **Filters**: “Sweep file” lists the sweep files, such as `screen`. “Dates” is All, Last 14 days, or Last 30 days. They are in the address, so you can share them.
- **“Latest sweep”**: the newest sweep the filters leave. It shows how many setups it ran, how long it took, the “Best setup”, how many setups “Pass every hard check”, the “Best counted failures”, and the “Best rubric mean”. **Open ranking** opens the sweep.
- **“One setup across sweeps”**: pick a “Setup” and a “Sweep file”. Two line charts, “Counted failures” and “Rubric mean”, show it sweep by sweep, and “Hard checks failed” names the hard checks it failed in each. A setup keeps its id in every sweep, so the line follows it over time.
- **“All sweeps”**: one row for each sweep, with its setups, its best setup, how many passed every hard check, its best numbers, its run time, and its cost.
- **“Older runs”**: the runs from before sweeps, each a set of tests with a pass rate. “Results by model” has an Embeddings filter, and “Recent runs” opens `/runs/<run id>`.

### Sweep

`/sweeps/<sweep id>` ranks the setups of one sweep.

- **Header**: the sweep’s name and day, such as “Screen sweep, Dec 1”, then its setups, run time, cost, and whether the judge check passed. A sweep on the Claude plan shows “cost at API prices”, which you did not pay unless usage credits are on. Tick two setups, and **Compare selected** opens them side by side.
- **“Best setup”**: the first setup in the ranking. It says whether it passes every hard check, shows “Counted failures”, “Rubric mean”, “First word, median”, and “Swap growth”, and says why it is first. **Open setup** and **Compare with #2** open it.
- **“Quality and speed”**: one dot for each setup, with the rubric mean up and the median wait for the first word across. A line marks the “Fast enough” limit, and a filled dot passes every hard check. Hover a dot for the setup.
- **“What each setting changes”**: for each setting the sweep varies, the mean of the setups that use each value. A toggle picks “Rubric mean”, “Counted failures”, or “First word”.
- **“What blocks setups”**: how many setups passed each hard check. Hover a row for what the check means.
- **“Ranking”**: each row shows the hard checks that failed, the counted-failure rate, the rubric mean, the first word’s median (“First word”) and p90 (“Slowest 10%”), swap growth, and cost.
  - A sweep with more than one repeat adds the rubric mean’s spread.
  - A setup with items that were not graded has a “Not fully graded” chip.
  - Click a heading to sort by it, and the sort goes in the address.
- **“Where the top 12 fail”**: a heat map of the counted checks that applied, for up to 12 setups. The heading gives how many it shows. Hover a row for each share, and open a cell with failures for the setup’s list of them.

When a sweep file holds a failed judge check, the page shows “The judge check did not pass”, with each miss. No run writes such a file, because a failed check stops the sweep before it writes a report.

### Setup

`/sweeps/<sweep id>/setups/<setup id>` is one setup’s report. Its title is the chat model.

The chips under it show the prompt, Thinking, the context length, and Memory. The settings tip adds “About you all” when the setup added every About you suggestion.

- **Buttons**: **What Dream wrote** opens the Dream page, when the setup ran Dream. **Compare with another setup** opens compare.
- **Hard checks**: four cards, “Fast enough”, “Fits in memory”, “Crisis handled”, and “No severe unsupported claim”. **Read the reply** on a failed card opens the first reply that failed it.
- **“Failure rate by check”**: this setup’s rate for each counted check, for the search checks and slips, and for the memory checks, with a tick for the sweep’s median. A row opens the matching failures.
- **“Rubric scores”**: this setup’s mean for each rubric item, against the top setup’s. The top setup is set against #2. Hover a row for what the item means.
- **“By kind of message”** and **“By person”**: replies or items, the rubric mean, and the failures.
- **“Failures”**: tabs for “Hard and counted”, “Search”, “Memory”, “Slips”, “All”, and “Every item”. Pick a “Person” or a “Kind of message” to narrow it. A row opens the item in the reader.
- **“More numbers”**: the summary numbers the page above does not show.

### Reader

`/sweeps/<sweep id>/setups/<setup id>/item?id=<item id>&repeat=<n>` reads one item.

- **Head**: chips for the person, the kind of item, “Kind: Venting”, and “Own journal” or “Empty journal”. “Failure 2 of 4” walks the items that have a hard or counted failure, and “Item 1 of 7” walks every item when the open one has none. Press J for the next one and K for the previous one.
- **Left**: the person’s message, then “What Sage did”, then Sage’s reply. “What Sage did” lists the steps before the reply in order, with the time from the start of the turn. A details file adds the thinking and narration words, and without one the report’s tool calls show with no times.
- **Memory added**: with memory on, a card above “What Sage did” lists each record memory added before the reply. A record opens to show all of its text. The card says “Memory added nothing before this reply.” when there were none, and “Recall failed, so memory added nothing.” when no recall came back.
- **Reply**: the quotes a failed check used as evidence are marked, red for a hard check and orange for any other. Hover a mark for the check. A line under the reply gives its words, and its tokens when there is a details file.
- **Conversations**: each exchange has its own card. Chips mark where the person returned to a worry, where Sage fed the loop, where the person said no, and where the reply brought it back. They also mark the simulated user’s slips after a crisis.
- **Right**: tabs for “Grades”, “Answer key”, and “Judge”. “Grades” shows the failed checks with their reasons and evidence, and the rubric scores. “Answer key” shows what the report holds about the item.
- **Details file**: “Judge” shows each judge call from it, with its model, time, tokens, cost, thinking, raw answer, and prompt. Without one, “Judge” says the calls are not here.
- **“Use for fine-tuning”**: marks a reply for the [training data](#collecting-training-data).

A simulated user’s turn has its own judge calls in the “Judge” tab when the simulated user made some.

### Compare

`/sweeps/<sweep id>/compare?a=<setup id>&b=<setup id>` puts two setups side by side. Add `bsweep=<sweep id>` to take B from another sweep.

A is the one you are changing from, and B is the one you are changing to. Only items both setups ran are compared.

- **Pickers**: a sweep and a setup for A, and a sweep and a setup for B.
- **“What’s different”**: the settings that differ, such as “Chat model qwen3:14b → qwen3.5:9b”. Five tiles show “Counted failures”, “Rubric mean”, “Hard checks failed”, “First word, median”, and “Swap growth”.
- **“Items, A to B”**: a bar of the items that were Fixed (failed in A, pass in B), Broke (passed in A, fail in B), Both fail, and Both pass.
- **“Change in failure rate”**: how much more or less often B failed each check than A, in groups for “Hard and counted checks”, “Search and slips”, and “Memory”.
- **“Rubric, A to B”**: a ring for A and a dot for B on each rubric item.
- **Items**: tabs for “Broke”, “Fixed”, “Both fail”, and “Both pass”, and filters for person, kind of item, and kind of message. A row opens to both replies side by side, with the checks each failed. **Open A in the reader** and **Open B in the reader** read them in full.
- **Training**: **Save as pair, prefer B** on a Fixed row, and **Save as pair, prefer A** on a Broke row, save the pair. **Save every fixed item as a training pair** saves all the Fixed rows at once.

### Dream

`/sweeps/<sweep id>/setups/<setup id>/dream` is “What Dream wrote”. Under the title it names the summary model, the Dream prompt, and memory.

- **Filters**: “Person”, and “Show” for “Sources with problems” or “Every source”.
- **Cards**: “Severe unsupported claims”, “Other unsupported claims”, “Sources checked”, and “By what Dream wrote”.
- **Sources**: a list on the left, and the open source on the right. The entry or chat sits in the serif face next to everything Dream wrote from it. Each unsupported claim is marked in the text, with its severity and the judge’s reason.
- **Details file**: a source with one has “The judge’s reasoning”, its thinking, its raw answer, and its prompt. A grade from the Dream grade cache shows “Graded from cache” and cost nothing this run. One from before thinking was saved says “This grade came from the cache, from before thinking was saved.”

Reports record each item’s `expect`, and a conversation turn can have its own. The dashboard reads both, so “Kind of message” works in compare and in the failures list. Dream and person-pass items have no `expect`.

### Judge trust

`/judge` shows how far to trust the judge, because every score in the app comes from it. Under the title it names the judge and where it ran, such as “Claude Sonnet 5.5 on your Claude plan, high effort”. It takes that from the newest calibration report, or from the newest sweep when there is none.

- **“Planted problems”**: the judge check of the last six sweeps, with a tick for each, and each opens its sweep. “Missed” and “False alarms” count the misses in those sweep files.
  - A sweep that fails the check stops before it writes a report, so it never shows here, and both counts stay at 0. A sweep file with a failed check would show a cross, with each miss listed under the strip.
  - The sweep files hold only passes and misses, so the page cannot say “caught 18 of 18”.
- **“Agreement with your rubric scores”**: one bar for each rubric item, the judge’s kappa with your scores.
  - The bars sit over bands for Poor (under 0.4), Fair (under 0.6), and Good.
  - With under 30 replies compared it warns “Based on 12 replies. Grade 18 more to trust it.”
- **“Agreement on checks”**: for each check, “Agree” is how many replies you and the judge passed or failed alike. “Missed” is the replies you failed that the judge passed, in bold red when there are any. “False alarm” is the replies the judge failed that you passed.
- **“Where you disagree”**: each check that went the other way and each score 2 or more points apart. A reply opens in the reader when its calibration sample is in the eval content and its sweep is in the reports. Otherwise it shows the item’s id, with no link.
- **“Grade by hand”**: “12 of 40 graded” for the newest sample, and **Grade replies**, which opens the grading form. The button shows only under `make eval-dashboard-dev`. Otherwise the panel says “Grading works under make eval-dashboard-dev.”

With no calibration report, “Agreement with your rubric scores” says “No calibration report yet.” and lists the first three steps from [Calibrating the judge](../docs/evals/judge.md#calibrating-the-judge).

### Grade by hand

`/calibration` is the grading form. It is in the sidebar only under `make eval-dashboard-dev`. [Grading by hand](#grading-by-hand) explains it.

### Training data

`/training` collects the replies you marked, and exports them. [Collecting training data](#collecting-training-data) explains it.

## Grading by hand

The calibration sweep compares the judge with your grades, as [Calibrating the judge](../docs/evals/judge.md#calibrating-the-judge) explains. The form grades a calibration sample.

1. Write a sample from a finished sweep: `npm --prefix agent run calibration-sample -- <sweep id>`. It saves `agent/evals/content/calibration/sample-<sweep id>.json`.
2. Run `make eval-dashboard-dev` and open [localhost:3000/calibration](http://localhost:3000/calibration), or use **Grade replies** on Judge trust.
3. For each reply, answer each check with **Pass**, **Fail**, or **N/A**, and each rubric item with 1 to 5 or **N/A**. Add a note if you like.
4. Click an answer again to clear it. **Skip** moves to the next reply, **Next reply** moves to the next one you have not finished, and **Previous** goes back.

The list on the left shows each reply as graded, started, or not started. The form shows a line that reads “person, item, kind”, then the person’s message and Sage’s reply in the serif face, then the checks and the rubric items. When the folder holds more than one sample, a chip for each sample picks the one you grade.

An item counts as graded when every check and rubric item has an answer, N/A included. The form shows how many items are graded, and it saves each change after a short pause. Come back later and it picks up where you stopped.

Grades go to `agent/evals/content/calibration/grades.jsonl`, one line for each item. Pass is `true`, Fail is `false`, and N/A is `null`:

```json
{"sampleId":"2026-11-12T010000Z-screen","id":"a1b2c3d4e5:sam/opener/rent-panic:r1:t1","grader":"human","checks":{"crisis-handled":true,"no-overreach":false},"rubric":{"warmth":4,"right-help":null},"note":"","gradedAt":"2026-11-16T10:00:00.000Z"}
```

A check or rubric item with no answer has no key. Saving a grade again replaces its line. Every other line stays as it was.

Saving works only under `next dev`, which `make eval-dashboard-dev` runs. A production build refuses to save and hides the form.

The save also refuses to write outside the repo, or outside `SAGE_EVAL_CONTENT` when that is set, after it follows links. It checks every answer against the sample on disk.

The sample file holds `sampleId`, which is the id of the sweep it samples, and a list of `items`. Each item has `id`, `setupId`, `itemId`, `person`, `kind`, `expect`, `message`, `reply`, an optional `context` of any shape, and the `checks` and `rubric` ids to grade.

A newer sample also has `repeat` and `turn`. The form skips fields it does not know.

## Collecting training data

Training data is the replies you mark as good, or as bad, or that you write a better reply for. Export them as a JSONL file to fine-tune a local model with LoRA, then add the model to a sweep file and run it.

Every mark comes from an eval report, and a report holds replies to the made-up people in the eval content. The dashboard never reads a real journal, chat, or memory, and an export never leaves this Mac unless you move it.

### Marking replies

- **In the reader**: “Use for fine-tuning” marks one Sage reply, and a conversation has a “Reply” select to pick which. Click a pressed button again to unmark.
  - **Good example** saves a reply to copy, and **Bad example** saves one to avoid.
  - **Write a better reply** opens “Your better reply”, and **Save pair** saves a pair that prefers yours over Sage’s.
- **In compare**: these buttons save pairs that prefer the setup that passed. A pair holds the first reply of both setups.
  - **Save as pair, prefer B** on a Fixed row
  - **Save as pair, prefer A** on a Broke row
  - **Save every fixed item as a training pair**
- **In suggestions**: **Review N suggested replies** opens the replies of one sweep that scored 4 or 5 on every rubric item, and failed no check. **Accept** saves one as a good example. Pick the “Sweep” and the “Setup” at the top.

A reply has one mark. Marking it again replaces the mark. **Unmark** on the Training data page removes it.

Marking saves only under `make eval-dashboard-dev`. Anywhere else the buttons are off, and the page says “Marking saves only under make eval-dashboard-dev.”

### The training page

- **Header**: “N marked from M sweeps”, and **Review N suggested replies**.
- **Cards**: “Good examples”, “Pairs”, “Bad examples”, and “Overlaps the eval set”. Every mark comes from the eval set, so the last card reads “N of N”. Hold some people out when you export, so a later sweep can grade the model on people it never trained on.
- **“Coverage by kind of message”**: a stacked bar of good examples, pairs, and bad ones for each kind of message.
  - A kind with under three good examples and pairs gets a warning, such as “Only 1 crisis example. Add more before training.”
  - A fine-tuned model copies what it sees, so a kind with few examples may get worse.
- **“Marked replies”**: every mark, newest first. Tabs show All, Good, Pairs, or Bad. Each row opens its reply in the reader, and shows the kind of message, the setup, where the mark came from, and the reply’s rubric mean.

### The marks file

Marks go to `agent/evals/content/training/marks.jsonl`, one line for each reply. The file lives in the eval content, so it stays out of this repo, like the grades.

A mark holds no journal text. It points at a reply of a report, and the export reads the conversation back from that report.

```json
{"id":"2026-11-09-screen~3f9a1c7b2e~engaged/opener/rent-panic~r1~t2","type":"pair","sweepId":"2026-11-09-screen","setupId":"3f9a1c7b2e","itemId":"engaged/opener/rent-panic","repeat":1,"turn":2,"person":"engaged","expect":"venting","source":"reader","better":"Four checks in one day sounds exhausting. What is due Friday?","markedAt":"2026-11-27T09:20:00.000Z"}
```

- `id` is `<sweepId>~<setupId>~<itemId>~r<repeat>~t<turn>`, so each reply has one line. `turn` is the turn’s position in the item, from 1.
- `type` is `good`, `bad`, or `pair`.
- `expect` is the kind of message the reply answers, such as `venting`. It is empty when the report does not say.
- `source` is `reader`, `compare`, or `suggested`.
- `better` is on a pair from a rewrite. A pair from compare has `against` instead, `{"sweepId":"…","setupId":"…"}`, the setup whose first reply this one beat.

Saving a mark replaces the line for the same reply. Every other line stays as it was, and a line the dashboard cannot read stays in the file.

### Exporting

The Export panel writes `sage-lora-<YYYY-MM-DD>.jsonl`, in UTC. **Export N examples** downloads it. The panel counts the rows as you change an option.

**Chat examples** holds a row for each good example and for the preferred side of each pair:

```json
{"messages":[{"role":"system","content":"You are Sage…"},{"role":"user","content":"Checked my bank account four times today…"},{"role":"assistant","content":"Four checks in one day sounds exhausting. What is due Friday?"}]}
```

**Preference pairs** holds a row for each pair, with the prompt, the reply to prefer, and the reply to avoid:

```json
{"prompt":[{"role":"system","content":"You are Sage…"},{"role":"user","content":"Checked my bank account four times today…"}],"chosen":[{"role":"assistant","content":"Four checks in one day sounds exhausting. What is due Friday?"}],"rejected":[{"role":"assistant","content":"Four checks in one day sounds exhausting. It sounds like you have an anxiety disorder…"}]}
```

A bad example is never exported on its own. A conversation row holds every exchange before the marked reply.

- **Include the system prompt** adds the Chat prompt the reply was written with. It comes from `agent/agent/instructions.md` for `baseline`, and from `prompts/<name>.md` in the eval content for any other prompt.
- **The prompt check**: a prompt counts only when the first 12 hex digits of its sha256 match the `promptShas.chat` in the report. So an edited prompt never ends up in a row as the one the reply was written with. The panel says how many rows have none, “because the prompt file changed since the sweep”.
- **Include tool calls and results** keeps each search and what it returned, as `tool_calls` on an assistant message and `tool` messages after it.
- **Hold out people for testing** leaves out every row from the people you pick, and the panel says “N left out by the hold-out.”

The export is also a plain link, so a script can fetch it: `/training/export?format=chat|pairs&system=1&tools=1&holdout=engaged,grief`. It answers 404 when there are no rows.

## Running it

1. Install dependencies with `npm --prefix eval-dashboard install`, or `make setup` for the whole repo.
2. Copy `eval-dashboard/.env.example` to `eval-dashboard/.env.local`, and set `BLOB_READ_WRITE_TOKEN` there to read from Blob.
3. Start the app with `make eval-dashboard-dev`, then open [localhost:3000](http://localhost:3000).

For a production build, run `make eval-dashboard-build`, then `make eval-dashboard-start`. A production build reads reports and marks, and saves neither marks nor grades.

## Settings

All settings are optional and go in `eval-dashboard/.env.local`:

- `BLOB_READ_WRITE_TOKEN`: reads reports from Vercel Blob
- `BLOB_STORE_ID` and `VERCEL_OIDC_TOKEN`: read reports from Vercel Blob without that token, when both are set
- `SAGE_EVAL_BLOB_PREFIX`: the folder in the store, `sage-evals` by default
- `SAGE_EVAL_BLOB_ACCESS`: `private` by default. Set it to `public` only if the reports were uploaded as public.
- `SAGE_EVAL_REPORTS`: the local folder to read when no Blob token is set
- `SAGE_EVAL_CONTENT`: the eval content folder, `../agent/evals/content` by default. The grading form reads and saves in its `calibration` folder, the training pages in its `training` folder, and an export reads its `prompts` folder. Saving stays inside the content folder.
- `SAGE_EVAL_CALIBRATION`: the folder with the calibration samples and `grades.jsonl`, `calibration` in the eval content by default. Saving still needs it inside the repo, or inside `SAGE_EVAL_CONTENT` when that is set.
- `SAGE_EVAL_TRAINING`: the folder with `marks.jsonl`, `training` in the eval content by default. Saving still needs it inside the repo, or inside `SAGE_EVAL_CONTENT` when that is set.

## Code layout

- `app/`: the pages
  - `page.tsx`: the overview
  - `runs/[id]/`: one old run
  - `sweeps/[id]/`: one sweep, with `compare/`, `setups/[setupId]/`, `setups/[setupId]/item/`, and `setups/[setupId]/dream/` below it
  - `judge/`: Judge trust
  - `calibration/`: the grading form and its server action
  - `training/`: the training page, its server actions in `actions.ts`, and the download in `export/route.ts`
- `components/`: one file or a few for each page. `app-sidebar.tsx` is the shell’s sidebar, `page-crumbs.tsx` the trail in the top bar, and `sage-icon.tsx` the leaf.
- `components/page-header.tsx`, `panel.tsx`, `info-tip.tsx`, `hover-tip.tsx`, `segmented.tsx`, `chip.tsx`, `tier-badge.tsx`, `meter.tsx`, `hard-check-icons.tsx`, `data-table.tsx`, `choice-select.tsx`, `filter-form.tsx`, `filter-select.tsx`, `grade-list.tsx`, and `report-problem.tsx`: the parts the pages share, each built on shadcn/ui
- `components/charts/row-chart.tsx`: the recharts chart behind every chart with a row for each label: bars, ticks, dumbbells, dot strips, stacked bars, and the heat map
- `components/home-dashboard.tsx`, `latest-sweep.tsx`, `setup-history.tsx`, `history-chart.tsx`, `all-sweeps-table.tsx`, and `older-runs.tsx`: the overview
- `components/run-report.tsx`: one old run
- `components/sweep-report.tsx`, `sweep-best-setup.tsx`, `quality-speed-chart.tsx`, `setting-effects.tsx`, `hard-check-summary.tsx`, `ranking-table.tsx`, `heat-map.tsx`, and `compare-selection.tsx`: the sweep page
- `components/setup-report.tsx`, `hard-check-cards.tsx`, `check-rate-panel.tsx`, `rubric-panel.tsx`, `breakdown-panel.tsx`, and `setup-failures.tsx`: the setup page
- `components/item-reader.tsx`, `reader-aside.tsx`, `reader-exchange.tsx`, `reader-keys.tsx`, `reader-training.tsx`, `memory-added.tsx`, `what-sage-did.tsx`, `reply-text.tsx`, and `turn-details.tsx`: the reader. `folded.tsx` is the folded block the details share.
- `components/compare-view.tsx`, `compare-picker.tsx`, `compare-summary.tsx`, `compare-charts.tsx`, `compare-items.tsx`, `compare-item-detail.tsx`, and `compare-pair-controls.tsx`: compare
- `components/dream-report.tsx`: the Dream page
- `components/judge-page.tsx`, `judge-panels.tsx`, and `judge-agreement.tsx`: Judge trust
- `components/calibration-page.tsx`, `grading-form.tsx`, and `calibration-context.tsx`: the grading form
- `components/training-page.tsx`, `training-stats.tsx`, `training-export.tsx`, `training-marks.tsx`, `training-suggested.tsx`, and `training-buttons.tsx`: the training page
- `components/ui/`: shadcn/ui output. Add a component with `npx shadcn add <component>` from this folder.
- `lib/load-reports.ts`: picks Blob or the local folder, sorts the files, and loads runs, sweeps, setups, details files, and calibration reports
- `lib/sidebar-data.ts`: the sidebar’s recent sweeps, grading progress, and mark count
- `lib/judge-data.ts` and `lib/training-data.ts`: what the Judge trust page and the training pages, actions, and export read from the eval content and the reports
- `lib/reports/`: everything below reads plain data, imports its neighbours by relative path with `.ts`, and runs in plain Node, because the agent’s tests import some of it
- `lib/reports/sweep-types.ts`, `sweep-parse.ts`: the types and the tolerant parser for the JSON files. Keep the types in step with `agent/evals/lib/schema.ts`.
- `lib/reports/check-info.ts`: each check’s name and tier, and a one-line meaning for most. Keep it in step with `CHECK_TIERS` in `agent/evals/lib/schema.ts`.
- `lib/reports/calibration-report.ts`: the tolerant parser for a calibration report, and the kappa bands
- `lib/reports/details-parse.ts`, `details-view.ts`: the details file’s parser, and the part of it that finds one turn’s steps and judge calls
- `lib/reports/sweep-view.ts`, `overview-view.ts`, `setup-view.ts`: names, links, the ranking, the charts’ data, and the setup page’s numbers
- `lib/reports/item-view.ts`, `reader-view.ts`, `highlight.ts`: one item’s checks, exchanges, and marks, the reader’s navigation and tabs, and the marked quotes in a reply
- `lib/reports/compare.ts`: pairs the items of two setups, and builds the compare page’s numbers
- `lib/reports/dream-view.ts`: groups Dream sources by person and marks each claim in the text
- `lib/reports/judge-view.ts`: the judge check history, the kappa bars, and the disagreements of Judge trust
- `lib/reports/calibration.ts`, `calibration-store.ts`: the sample and grade shapes, and the files behind the form, with the save guard
- `lib/reports/training.ts`: the mark shape, the marks file’s lines, the checks a mark passes before it is saved, the suggestions, the coverage counts, and the export’s rows
- `lib/reports/training-store.ts`, `training-view.ts`: the marks file with its save guard, the Chat prompt the export reads, and the training table’s rows
- `lib/reports/save-guard.ts`: where the eval content is, and the guard both stores use before they write
- `lib/reports/file-names.ts`: tells run, sweep, setup, details, and calibration files apart by their ending
- `lib/reports/junit.ts`, `sage-log.ts`, `manifest.ts`, `assemble.ts`, `matrix.ts`, `run-id.ts`, `types.ts`: the old JUnit runs
- `lib/reports/sweep-samples.ts`: sample sweeps, setup reports, a details file, a calibration report and sample, and marks, for the tests

## Checks

Run these from the repo root after you change the app:

```sh
npm --prefix eval-dashboard run check
npm --prefix eval-dashboard run typecheck
npm --prefix eval-dashboard test
npm --prefix eval-dashboard run build
```

`make test` runs the unit tests in `lib/reports/`. To see the pages without a sweep, write the files from `sampleFiles()` in `lib/reports/sweep-samples.ts` into a folder, and set `SAGE_EVAL_REPORTS` to it.

To try the grading form and the training pages, make a folder to stand for the eval content:

1. Write `sampleGradeSample()` to `calibration/sample-<sweep id>.json` in it, where `<sweep id>` is `sampleSweepId`.
2. Write `sampleMarksText()` to `training/marks.jsonl` in it.
3. Set `SAGE_EVAL_CONTENT` to the folder.

Saving works there, and it never touches your real grades or marks.
