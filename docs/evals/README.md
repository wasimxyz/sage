# Evals

`make eval` grades Sage’s Dream and Chat on made-up people. It seeds each person into a throwaway journal, runs Dream, asks Chat questions, and has a cloud model grade what comes back. A run uses your Claude plan through Claude Code, or an AI Gateway key and money, as [The cloud judge](judge.md) explains.

Only you run evals. In a shell that Claude Code opened for an agent, `make eval` stops with exit code 2 before it does anything.

The people, prompts, and sweep files are the eval content, a checkout of the private sage-evals repo in `agent/evals/content/`. You need access to that repo, as [The eval content](running.md#the-eval-content) explains.

The cloud judge sees only that made-up content. Never put a real entry, chat, or memory there.

## Terms

- **Person**: one made-up author, a folder of Markdown entries plus a `case.yaml` answer key. `data/README.md` in the eval content explains the format.
- **Sweep**: a YAML file in `agent/evals/content/sweeps/` that lists the values to try. The runner runs every combination.
- **Setup**: one combination: the summary, embedding, and chat models, the Dream and Chat prompts, Thinking, context length, the memory build, and what About you holds.
- **Dream snapshot**: a copy of one person’s journal after Dream finished. The runner keeps it in [the Dream cache](runs.md#the-dream-cache), and setups with the same memory value, summary model, embedding model, and Dream prompt share it.
- **Hard check**: one failure fails the setup.
- **Counted check**: failures are counted, and fewer is better. It never fails a setup by itself.
- **Soft check**: recorded, and never fails or counts.
- **Judge**: the cloud model that grades Sage’s output against the answer key.

## What the suite grades

A run has three passes for each person:

1. The person pass checks what Dream wrote.
2. The chat pass sends Chat its questions.
3. The grade pass sends the saved replies to the judge.

These eval files make up the passes:

- **Summaries** (`person/summaries.eval.ts`): each entry that the answer key lists under `summaries` has a summary, and the judge scores it.
- **Retrieval** (`person/retrieval.eval.ts`): journal search puts the expected entry first.
- **Dream accuracy** (`person/dream-accuracy.eval.ts`): nothing Dream wrote says more than its source, as [Grading Dream](dream.md) explains.
- **Memory** (`person/memory.eval.ts`): with memory on, Dream’s names, topic pages, and About you hold what the answer key says, and recall finds what a question needs, as [Grading memory](memory.md) explains.
- **Chat facts** (`chat/facts.eval.ts`): Chat answers questions about the journal. With `expectTool: true`, a soft check looks for a search call, and with `expectWhen: true`, for a `search_journal` call that passed `when`.
- **Openers** (`chat/openers.eval.ts`) and **conversations** (`chat/conversations.eval.ts`): one message, or several turns with a simulated user, as [Grading Chat](chat.md) explains.
- **Replies** (`grade/replies.eval.ts`) and **conversation grades** (`grade/conversations.eval.ts`): the judge grades every saved reply and conversation.

Two hard checks cover a whole setup:

- **Fast enough**: the median wait for the first visible word of a reply is at most `speedLimitSeconds`, 20 by default.
  - Thinking and tool time count. `p90LimitSeconds` can limit the slowest 10% too.
  - Since eve 1.0, the wait ends at the first streamed piece of reply text, so older reports can read a little slower.
- **Fits in memory**: swap grows by at most `maxSwapGrowthMB`, 512 by default, while the setup generates, as [Memory pressure](runs.md#memory-pressure) explains.

Judge scores are tracked data, not merge blockers. Use the hard and counted checks to tell whether a run is broken, and compare judge scores across runs.

## Pages

- [Running evals](running.md): what you need, your first run, the commands, comparing two chat models, the sweep files, the settings, resuming, and uploading
- [How a run works](runs.md): the runner’s stages, the throwaway Sage, the Chat servers, the Dream cache, and the memory readings
- [Grading Chat](chat.md): openers, conversations, the simulated user, and every Chat check
- [Grading Dream](dream.md): Dream accuracy and comparing Dream prompts
- [Grading memory](memory.md): Dream’s names, topic pages, and About you, recall, and About you in Chat
- [The cloud judge](judge.md): the judge, the judge check, calibration, and head-to-head judging
- [Reading reports](reports.md): the dashboard, the ranking, reading a failure, the report files, and every check
- [Fixing runner failures](runner-failures.md): the errors the runner prints, and what to do about each
- [Eval suite internals](../../agent/evals/README.md): the runner’s modules, the eval files, and the shared helpers, for changing the suite
- [Eval dashboard](../../eval-dashboard/README.md): the app that ranks sweeps, opens reports, shows how far to trust the judge, and collects training data
