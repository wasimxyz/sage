# Sample data

This page explains how to fill the dev app with sample entries and chats, and how to reset it. Both commands touch only the dev app, never your own journal. [Developing Sage](development.md#add-sample-data) has the short version.

## Seeding the dev app

`make seed-dev` runs `seed-dev.sh`. It resets the dev app and fills its journal with sample entries, so the next `make dev` has entries in the Journal tab. It never touches the packaged app’s data, and the models in `~/.ollama` stay.

Download the two models first, because a journal with entries skips setup, which is what downloads them. If you already seeded, get the chat model in Settings > Models and the embedding model in Settings > Dream.

It does not run Dream or start a chat. Run those by hand, or use `CHATS=1`, as [Seeding chats](#seeding-chats) explains. `make screenshots` captures a copy of the seeded journal, as [Screenshots](../scripts/README.md#screenshots) explains.

The entries are the Markdown files in `scripts/seed/`. Each has a `title` and a `date` in frontmatter, and the rest of the file is the body.

`make seed-dev SEED=/path/to/folder` seeds a different folder of files in the same format. A person folder under `agent/evals/content/data/people/` works too: only its top-level `.md` files count, and the script refuses a person with no entries.

### Seed dates

The dates in the files are a baseline. The entries name weekdays, such as trivia on Thursdays, so the script moves every date by the same whole number of weeks:

1. The latest date across the files is the baseline.
2. The target is the last day on or before today that falls on the same weekday.
3. Every date moves by the days from the baseline to the target.

The newest entry lands in the last 7 days, on today if today is that weekday. Each entry keeps its weekday, and the gaps between entries stay the same.

Dates are calendar days in your time zone. For example, if the newest file says Sunday 2026-10-25 and today is Wednesday 2026-11-11, every date moves 14 days, so 2026-07-30 becomes 2026-08-13.

To change the entries, edit the files and leave the dates as a baseline. The script works out the move each time it runs.

### What the script does

The script runs these steps in order and stops at the first failure:

1. It reads every seed file and works out the dates. A file with no title, a bad date, or an empty body stops the script before it builds or deletes anything. It prints how far the dates move.
2. It builds an automation binary under `zig-out/seed`, so `zig-out/bin/Sage` stays a normal build. `SAGE_MEMORY=true make seed-dev` builds it with memory on, to match `SAGE_MEMORY=true make dev`.
3. It runs `reset-dev.sh`, which asks first and refuses while the dev app or the Chat agent is running. If you say no, the script stops and nothing is deleted. `make seed-dev YES=1` skips the question.
4. It starts the binary as the dev app, from a scratch folder with a blank page. It gives the app the Chat sessions folder `make dev` uses, so the app can finish switching memory off.
5. It saves each entry through `journal.save`, as `make eval` does. Word counts match what Import saves for the same file.
6. It stops Sage, then deletes the scratch folder and `zig-out/seed`.

Because of the reset, a second run replaces the entries instead of adding them again.

The new journal has no lock and no encryption. It has entries, so the next `make dev` skips setup, as [First-launch setup](onboarding.md#when-setup-shows) explains. Run `make reset-dev` to see setup again.

When `make dev` loads the entries, Sage embeds them, as [The journal](journal.md#writing-and-saving) explains. Start Dream from the sidebar to write summaries and memories.

### Seeding chats

`make seed-dev CHATS=1` also fills the Chat tab with real conversations.

Sage’s side is the real Chat agent on `qwen3.5:9b` with Thinking on. It calls the real tools against the new journal. A run takes about 15 to 35 minutes, most of it Dream.

The chats are in `scripts/seed/chats.yaml`: Ben’s card, then five chats in order. Each chat has Ben’s first message, word for word. It also has a beat for each later message, saying what Ben gets to or admits next.

The same local model plays Ben. It reads his card, the beat, and the messages so far, and replies to Sage’s last one in his voice. It never sees tool calls or Sage’s thinking.

Nothing goes to a cloud model.

| Chat | Messages from Ben | Shows |
| --- | --- | --- |
| `party` | 3 | Working through whether to go to the engagement party |
| `quiet` | 2 | Naming the going-quiet pattern across entries |
| `toast` | 3 | Finding what Ben wants to say in Jason’s toast |
| `long-day` | 1 | Listening, with nothing to fix |
| `booked` | 1 | Finding the `party` chat with `search_chats` |

With `CHATS=1`, the steps change like this:

1. Before the build, `--check` also reads `chats.yaml`, and the script checks that `qwen3.5:9b` and `nomic-embed-text` are downloaded. A bad file, a missing model, or a `SEED` folder with no `chats.yaml` stops the script before anything is deleted.
2. After the entries are saved, Dream reads them. Chat searches the summaries Dream writes, so the chats need this first.
3. The script starts an `eve dev` server from `agent/` on a free port. The server reads the token in the dev app’s `agent-server.json`, never the packaged app’s. Its sessions end when it stops, so the next message you send in a seeded chat starts a new session that is given the earlier messages.
4. It holds the chats one at a time. Each finished chat is saved through `chat.save` with the whole event stream, as the Chat screen saves a turn, and its messages are indexed. The title is the first message cut to 60 characters, as the Chat screen does.
5. It stops the server, and Dream runs again. That pass writes chat titles and summaries, and memories in a memory build.
6. It prints every chat: Ben’s messages, the tools Sage ran, Sage’s replies, and any warning.

The chats run on the Mac’s clock, a few minutes apart, after the newest entry. Their times are not moved.

Each chat is checked when it ends. Every Sage turn must finish with visible text on `qwen3.5:9b`. A chat with `expect` in `chats.yaml` must run that tool.

A chat that fails runs once more on a new session. If it fails again, the script saves the turns before the first bad one, without a session, and prints a warning. A chat with no finished turn is not saved.

The replies change from run to run. Read the printed chats, and run the seed again if one reads badly.

To change a chat, edit `chats.yaml`. Keep weekday names out of the messages, because the entries move to a new weekday each run.

`make test` runs `security-tests/seed-dev-dev-only.sh`. It checks that:

- the script names only the dev app, and builds only under `zig-out/seed`
- it reads the seed files and builds before it resets
- it gives the app the Chat sessions folder
- with `CHATS=1`, it checks the models before the reset, and the Chat agent gets the dev app’s `agent-server.json`
- `agent/scripts/seed-dev-chats.ts` names no cloud model or gateway

`make test` also runs three test files in `agent/scripts/`:

- `seed-dev.test.ts` checks that the seed files and `chats.yaml` parse, and that `--check` names a bad file.
- `seed-dates.test.ts` checks the date move.
- `seed-dev-chats.test.ts` checks Ben’s messages, the checks and the second run, and that a saved chat reads through eve’s `conversationOf` as the Chat screen shows it.

## Resetting the dev app

`make reset-dev` runs `reset-dev.sh`. It deletes what the dev app keeps, so the next `make dev` opens [first-launch setup](onboarding.md) the way a new user sees it. It never touches the packaged app’s data in `com.wasimxyz.sage`, and the models in `~/.ollama` stay.

The script deletes these:

- `~/Library/Application Support/com.wasimxyz.sage-dev`: `app.db`, `.memory-feature-mode` (the file that says whether the last build had memory on), and window positions
- `agent/.eve/.workflow-data`: the Chat session files `make dev` wrote with earlier eve releases
- `~/Library/WebKit/Sage`, `~/Library/Caches/Sage`, `~/Library/HTTPStorages/Sage`, and `~/Library/HTTPStorages/Sage.binarycookies`: the web view’s local storage and caches
- The `journal-data-key` Keychain item for `com.wasimxyz.sage-dev`: the Touch ID copy of the data key. A dev build has no provisioning profile, so the item lives in the login keychain, as [The Touch ID Keychain mirror](security/keychain.md#builds-without-a-provisioning-profile) explains

The script refuses to start in these cases:

- A process has the dev `app.db` open, or the Chat agent answers on port 2000. Quit Sage and stop `make dev` first.
- Input is not a terminal and `YES=1` is not set.

Otherwise it lists what it found and asks first, and the default is no. `make reset-dev YES=1` skips the question.

The script ignores `SAGE_DATA_DIR`, so it never deletes a folder the environment names. It keeps no backup, so copy the data folder first if you want to keep a dev journal.

When you say no, the script exits 0. Set `RESET_DEV_DECLINED_STATUS` to change that status, so `seed-dev.sh` can tell a declined reset from one that ran.

`make test` runs `reset-dev.test.sh`. It runs the script against a temporary home folder, with stand-ins for `lsof`, `curl`, and `security`.
