# How a run works

This page explains what the runner does after you start a sweep: its stages, the throwaway Sage it starts for each person, and the Chat servers and their token. It also covers what memory added before each reply, adding About you, Chat prompts, past chats, the Dream cache, and the memory readings. [Running evals](running.md) covers the commands.

## What a run does

The runner works in stages and prints a heading for most of them:

1. **Plan.** It reads the sweep file and every person.
   - It checks the data, such as an entry dated after 2026-11-15 or a reference that matches no entry.
   - It picks the people the sweep covers and counts the Sage starts, Chat server starts, and model loads.
   - A sweep that runs conversations also checks [the simulated user](chat.md#the-simulated-user).
2. **Chat prompts and grade target.** It builds these, and checks each with `eve info --json`:
   - An app root for each Chat prompt: a copy of the Chat agent with that prompt, as [Chat prompts](#chat-prompts) explains
   - The grade target: a stub app that the person and grade passes point at
3. **Models and estimate.** It checks the models, then prints [the estimate](running.md#the-estimate-and-the-spending-cap). `--dry-run` ends here.
   - It starts a temporary Ollama on `127.0.0.1:11436` and asks it about each model.
   - When the sweep names a [cloud model](running.md#cloud-models), that Ollama takes a free port. The runner starts the cloud stand-in, which answers in Ollama’s place, and asks that instead.
   - It stops on a chat model that cannot call tools, or a summary or embedding model that cannot do its job.
   - A chat model that cannot think runs with Thinking off.
4. **Sign-in and question.** It checks that the judge can run, then asks “Continue? [y/N]”, unless you passed `--yes`.
   - On the Claude plan, the run stops with exit code 2 when Claude Code isn’t signed in to a plan.
   - On AI Gateway, it stops with exit code 2 without a gateway key.
5. **Judge check.** It runs [the judge check](judge.md#the-judge-check). A failure stops the sweep before anything is pulled, built, or seeded.
6. **Pull.** It pulls each missing model, then stops the temporary server so Sage can use the port. With a cloud model, the server and the stand-in keep running until the sweep ends, and Sage uses the stand-in.
7. **Build.** It builds Sage with automation once for each memory value, under `zig-out/eval-mem0-<pid>` and `zig-out/eval-mem1-<pid>`, where `<pid>` is the runner’s process id.
   - `zig-out/bin/Sage` stays the `make build` binary.
   - The runner deletes both builds on exit, and the next run deletes what a killed one left.
8. **Run.** It runs one unit for each person, as the next list explains. On the Claude plan, it waits out the plan’s usage limit, as [The estimate and the spending cap](running.md#the-estimate-and-the-spending-cap) explains.
9. **Reports.** It writes the reports, prints the ranking and the real hours and cost, and asks about an upload.

A unit is one person under one Dream snapshot. For each unit, the runner:

1. Makes a throwaway data directory and copies in the Dream snapshot when the cache has one.
2. Starts Sage there. Sage starts its own Ollama on `127.0.0.1:11436`, because it is not in an app bundle. With a cloud model, Sage gets the stand-in’s port in `SAGE_EVAL_OLLAMA_PORT` and starts no Ollama.
3. On a cache miss, seeds the person’s entries through the bridge with `agent/scripts/seed-dataset.ts`, waits for Dream, and saves the snapshot.
4. Runs the person pass: summaries, retrieval, and Dream accuracy and the memory test when the sweep names them.
5. Starts a Chat server for each Chat prompt. For each setup, it loads the chat model, runs the chat pass, and hands the grade pass to a background pool. With `about: all` setups, it adds About you first, as [Adding About you](#adding-about-you) explains.
6. Stops Sage, copies its log and manifest to `agent/evals/reports/`, and waits for its Ollama to exit, unless it started none.

The `new-user` unit also sends everyone’s `alsoEmpty` openers and conversations, because its journal is the empty one.

Each Sage starts with no window on screen and no Dock icon, so a run doesn’t take your focus. The runner drives Sage through the bridge, so the window would only show a blank page. The runner sets `SAGE_EVAL_HIDE_WINDOW` for this, and only an automation build reads it.

Each person gets a new Sage and a new Ollama, so a model loads again for each person. Person and chat evals run one at a time, because local models cannot share the GPU well. Grade evals run four at a time in each of up to two processes, so grading one setup overlaps with generating the next.

A unit that fails does not stop the sweep. The runner lists the problems at the end and exits with code 1, as it does when an eval fails. Press Ctrl-C once to stop the processes the runner started, and again to quit at once.

With a cloud model on the Claude plan, the plan’s usage limit can stop Dream or a chat partway. A unit whose Dream was stopped saves no snapshot and ends. Both run again once the limit resets, and neither counts as a failure.

## The eval server and its token

`eve eval` sends `EVE_EVAL_AUTH_TOKEN` only to a URL target. For a local target it starts its own server with no token, so the runner starts the servers itself and points every pass at one with `--url`.

For each Chat prompt of a unit, the runner:

1. Starts `eve dev --no-ui --no-default-extensions --host 127.0.0.1 --port 0` from the prompt’s app root, with `SAGE_DISCOVERY_FILE` set to the throwaway `agent-server.json`. With memory on, it is set to the recall proxy’s copy instead, as the next section explains. The server loads the workflow guard, and eve picks a free port.
2. Waits on `GET /eve/v1/health`, which needs no token.
3. Reads `token` from that file and gives it to the chat pass as `EVE_EVAL_AUTH_TOKEN`.

The person and grade passes never send Chat a message. They point at a stub app built in `agent/.eval-roots/run-<pid>/_target/` with a mock model, which carries no token. The person pass reads Sage’s local agent server directly, through the same discovery file.

The runner never prints the token and never reads it from `agent/.env`, and it replaces it with `[redacted]` in logs. A bare `npm --prefix agent run eval` runs a local `eve eval` with no token, so its Chat turns get 401.

## What memory added

With memory on, Chat’s recall asks Sage for the topic pages, About you, and the entries and chats close to each message. Then eve adds them to the model’s context before the reply, but not to the session stream an eval reads. So the runner writes them down itself, for memory-on setups only:

1. Before it starts the Chat server, it starts the recall proxy in `agent/scripts/eval/recall-proxy.ts`. The proxy listens on a socket of its own.
2. The proxy writes `agent-server.recall.json` beside `agent-server.json`. The copy keeps every field and the token, and names the proxy’s socket.
3. The Chat server reads the copy. Every request and answer passes through unchanged, and Sage still checks the token.
4. The proxy writes each `POST /memory/recall` to `recall-<prompt>.jsonl` in `dream/<snapshot id>/<person>/` of the run folder. A line holds the body, the status, and Sage’s answer, and never the headers or the token.
5. The chat pass gets the log as `SAGE_EVAL_RECALL_LOG`. After each turn, `sendTurn` reads the lines the turn added and rebuilds the records with the agent’s own `recallRecords`.
6. The proxy stops with the Chat server.

Chat sends one message at a time, so the new lines belong to the turn. A line counts when its `latest` starts the message sent. Each Sage turn then holds `recalled`, and `recallFailed` when no recall came back with an answer, as [What a setup report holds](reports.md#what-a-setup-report-holds) explains.

The memory test calls recall too, from the person pass, with no proxy. It sends each question as Chat would on a first turn, as [Grading memory](memory.md#recall) explains.

## Adding About you

A setup with `about: all` runs Chat with every About you suggestion added, as [About you in Chat](memory.md#about-you-in-chat) explains. In a memory-on unit, the runner:

1. Runs the person pass, so the memory test reads About you as Dream left it.
2. Runs the `about: none` setups, with a Chat server for each Chat prompt.
3. Reads the ids of the suggestions from the unit’s `app.db`, read-only.
4. Adds them with the `memory.topicSave` bridge command, at most 60 lines a call, as `agent/scripts/eval/about.ts` shows.
5. Writes the ids to `about-pins.json` in `dream/<snapshot id>/<person>/` of the run folder.
6. Runs the `about: all` setups, with a new Chat server for each Chat prompt.

The Dream snapshot stays as Dream left it, so each unit adds the lines again, and so does a resume. A memory-off unit never adds any.

## Chat prompts

A Chat prompt is the `instructions.md` that Chat runs with. The runner never edits `agent/agent/`. Instead, it builds `agent/.eval-roots/run-<pid>/<prompt>/` for each prompt in the sweep, a copy of the agent with `instructions.md` replaced:

- `baseline` copies the live `instructions.md`, so every prompt runs under the same conditions.
- Any other name is a file at `agent/evals/content/prompts/<name>.md`. `prompts/README.md` in the eval content describes them.
- The `instructions/` folder stays as it is, and `eve info --json` must report every tool the live agent has.

The runner deletes its `run-<pid>` folder on exit, and git ignores `agent/.eval-roots/`.

## Past chats

A person’s `chats/` folder holds earlier chats with Sage, so past-chat questions have something to find. `data/README.md` in the eval content explains the format. A person with past chats is seeded in two stages:

1. Sage saves each chat with `chat.save`, as the Chat screen does, and indexes its messages with `embeddings.generate`.
2. The runner stops Sage and moves the chats to their own days in the throwaway database.
3. It starts Sage again and runs Dream.

The second step is needed because Sage stamps a saved chat with the real clock, and the core never reads `SAGE_TODAY`. Without it, a chat from 2026-09-12 would look as if it were saved on the day of the run, and “last month” would not find it. Each chat moves to noon UTC on its day, with events a minute apart, as `agent/scripts/eval/chat-times.ts` shows.

The rewrite touches only the seeded chats in `app.db` in a throwaway `sage-eval-*` folder, and refuses any other path. It runs with Sage stopped, because only Sage’s loop thread writes to the database.

## The Dream cache

After Dream finishes, the runner copies the throwaway SQLite file and the journal-id manifest into `agent/evals/.cache/dream/<key>/`. The next run with the same inputs copies that snapshot back and skips seeding and Dream. Each person has their own snapshot, so editing one person’s entries runs Dream again for that person only.

The key is a hash of these inputs:

- The person’s entries and past chats
- The summary and embedding models, with their Ollama digests
- The Dream prompt text, or a marker for the built-in prompts
- The memory value
- The Dream and seeding source files that `dreamSourceFiles` and `seedSourceFiles` list in `agent/evals/lib/cache.ts`
- Every `.sql` file in `src/schema/`, so a new migration runs Dream again for every person

A cloud model’s digest is a hash of `cloud`, its AI Gateway id, and the stand-in’s source, with `agent/evals/lib/claude-cli.ts` on the Claude plan. So an edit to the stand-in runs Dream again only for the cloud models, not for every local one.

Chat settings, the judge, and `case.yaml` are not in the key, so editing a check does not run Dream again. To skip the cache for one run, use `SAGE_EVAL_CACHE=0 make eval`. To delete it, run `rm -rf agent/evals/.cache`.

The Dream accuracy grades are kept in the same folder, as [The grade cache](dream.md#the-grade-cache) explains.

A Dream run that runs out of time, or that you stop with Ctrl-C, saves no snapshot. The runner keeps its journal in `agent/evals/.cache/dream/unfinished/<key>/` instead:

1. It stops Sage, because Dream can write until then.
2. It copies `app.db` and `manifest.json` into that folder, in place of an older copy.
3. The next run with the same key starts from this journal and skips seeding.
4. Dream does only what is left, with a new time limit.
5. The runner saves the finished snapshot as usual.

The person still counts as failed in the first run, so pick the sweep up with `--resume`. To start that person’s Dream over instead, delete the folder. Nothing is kept when seeding did not finish, when the Claude plan’s usage limit stopped Dream, with `SAGE_EVAL_CACHE=0`, or after a second Ctrl-C.

## Memory off and on

Packaged builds leave memory off, so the runner builds Sage once for each `memory` value in the sweep. `default.yaml`, `dream.yaml`, and `memory-ab.yaml` run both. `memory.yaml` and `deep-memory-on.yaml` run memory on, and the other shipped sweeps that start Sage run memory off.

- With memory off, Dream writes no names or lines, and Chat has no `facts__search_memories` tool.
- With memory on, the runner records what memory added before each reply, as [What memory added](#what-memory-added) explains. The memory test and `about: all` need memory on.
- Summaries, retrieval, and Chat facts run with either build.
- Each memory value has its own Dream snapshots. [Memories](../agent/memories.md) explains the feature.

## Memory pressure

A model too big for the Mac pushes memory out to swap, and everything slows down. While a setup loads its model and runs the chat pass, the runner samples two things every three seconds:

- Swap in use, from `sysctl vm.swapusage`
- The size of the models Ollama has loaded, from `/api/ps`

Swap in use before the pass is the baseline, and swap growth is the highest sample above it. The runner keeps one reading for each pass in `agent/evals/.runs/<sweep id>/memory/<setup id>.jsonl`, and the report uses the worst pass. The hard check **Fits in memory** fails the setup when the growth is over `maxSwapGrowthMB`, and a setup whose swap could not be read is not judged.

Other apps change swap use too, so close them before a sweep. The grade pass talks to the cloud, so it is not measured. The code is in `agent/scripts/eval/memory-pressure.ts`.
