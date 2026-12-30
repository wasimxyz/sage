# Sage Local

This page covers Sage Local, the packaged build for trying a change. It explains how that build differs from the real app, how to copy the dev journal into it, and the smoke test that checks a packaged app.

`make package-local` builds Sage Local, a packaged app that stays apart from your installed Sage. Use it to try a change in a packaged app. Never open the app that `make package` builds for that, because it opens your own journal and its Keychain item.

## How it differs from the real app

Sage Local differs from the real app in these ways:

- **Name**: the app is `zig-out/local/Sage Local.app`, with the bundle id `com.wasimxyz.sage-local`. The menu bar, About, Hide, and Quit say “Sage Local”, and the window title stays “Sage”.
- **Data**: the journal is in `~/Library/Application Support/com.wasimxyz.sage-local`. The Keychain item and macOS’s web storage use the same id. Every worktree’s Sage Local shares them.
- **Ports**: Sage Local runs Ollama on 11437 and Chat on 2002. [Builds](architecture.md#builds) lists the ports of every build.
- **Updates**: it has no update feed. It checks nothing at launch and has no **Check for updates** item, so an update can never swap it for the real app.
- **Models**: it uses `~/.ollama/models`, as every Sage does. Deleting a model in Sage Local deletes it for every copy.

The recipe runs the `package` steps with `-Dlocal=true` and `-Dinstall-prefix` set to `zig-out/local`. Then it sets the bundle id and the two names in `Info.plist` with PlistBuddy. That must come before `copy-agent-into-app.sh`, which signs the app, because editing the plist after it breaks the seal.

`zig-out/bin` and `zig-out/package` stay as they are. `SAGE_MEMORY=true make package-local` builds with Memory on.

## Seeding Sage Local

`make seed-local` runs `seed-local.sh`. It replaces Sage Local’s journal with a copy of the dev journal that `make seed-dev` wrote, so Sage Local opens the same entries and chats as `make dev`.

It writes only Sage Local’s data, and it only reads the dev journal. It ignores `SAGE_DATA_DIR`.

1. It stops with “There is no dev journal to copy. Run make seed-dev first.” when `~/Library/Application Support/com.wasimxyz.sage-dev/app.db` is missing.
2. It stops while Sage Local runs: when a process has Sage Local’s `app.db` open, or when something listens on port 11437 or 2002.
3. It copies the dev journal into a scratch folder with `sqlite3 -readonly` and `.backup`. The dev app can be open or closed. A clean quit leaves no `app.db-wal`, and `sqlite3 -readonly` can’t open the journal without it, so the script then adds `immutable=1`.
4. It clears each chat’s Chat session in the copy, and copies `.memory-feature-mode`, the file that says whether the last build had memory on.
5. It runs `PRAGMA quick_check` on the copy.
6. It stops when the dev journal is encrypted with no password, because the Touch ID key stays with the dev app and only the recovery key would open the copy.
7. It turns Touch ID off in an encrypted copy. An old Touch ID key could still be in Sage Local’s data protection keychain, which `security` can’t be counted on to reach. The password still opens the copy, and turning Touch ID on in Sage Local stores a new key.
8. It lists what it will delete and asks. With no terminal, it stops unless `YES=1` is set. It asks only when there is something to delete.
9. It deletes Sage Local’s `journal-data-key` Keychain item first, then its data folder and its web storage, caches, and cookies under `~/Library` and `/var/folders`.
10. It moves the copy in.

If memory is on in the dev journal, build Sage Local with `SAGE_MEMORY=true` too. A Sage Local without memory deletes the copy’s chats and memories at the first unlock, as [Memories](agent/memories.md#turning-memory-on) explains.

A few things to know when you run more than one copy:

- Quit one worktree’s Sage Local before you open another’s. They share the ports and the journal.
- A newer worktree’s Sage Local may migrate the shared journal, and an older one then quits at launch. Run `make seed-local` to give it a fresh copy. If a newer `make dev` migrated the dev journal too, run `make seed-dev` first, which replaces that journal.
- Each rebuild is signed again, so macOS asks again for the microphone and may ask for access to the login keychain.

`make test` runs `scripts/seed-local.test.sh`. It runs the script against a fake `HOME`, with stubs for `lsof`, `ps`, `security`, and `getconf`, and checks that:

- each refusal deletes nothing
- a run replaces only Sage Local’s data and its one Keychain item
- Touch ID goes off only in an encrypted copy
- the dev journal copies with the dev app open or closed
- it can run twice in a row

`security-tests/package-local-isolated.sh` checks the recipe and what the script names.

## Smoke test

`make smoke-local` builds Sage Local, then runs `smoke-local.sh`. It launches a copy of the app five times on scratch journals and checks that the packaged app works as a whole.

Run it when a change touches packaging, launch, the lock, Chat’s server, or local AI. `make precommit` and CI don’t run it.

It never opens a journal of yours, and it never downloads a model. Quit Sage Local first, because the copy uses its ports, 11437 and 2002.

- **The app as built**: the first launch runs the Sage that `make package-local` built. It has no automation, so the script checks it from outside.
- **The automation core**: for the other launches, the script builds the core with automation on and swaps it into the copy. The page, the Chat agent, Node.js, Ollama, and the speech library stay the ones that were built.

No launch shows a window or a Dock icon. An automation build hides its window when `SAGE_EVAL_HIDE_WINDOW=1` is set, and the app as built ignores that.

So for the first launch, the script loads a small library into Sage, `smoke-local/hide-window.m`, that stops macOS from showing the window. The app’s own code stays as built. The script stops if the library did not load.

A run goes like this:

1. It stops before the build if a port is in use. After the build, it checks the signature of the app that `make package-local` built.
2. It copies the app to `zig-out/smoke-build`, changes the bundle id to `com.wasimxyz.sage-local.smoke`, keeps the copy out of the Dock, and signs it again.
3. **The app as built**: the page starts setup on a new journal. Ollama and Chat run from inside the app, Ollama has the version `fetch-ollama.sh` pins, and Chat answers its health check.
4. **A new journal**: an entry saves, reads back, and turns up in search. Local AI and Chat are ready, the speech library loads, and local AI embeds the entry. Sage locks and unlocks with a password, and encryption turns on.
5. **The same journal, opened again**: Sage starts locked, and the entry’s text is not readable in `app.db`. The password opens it, and Chat starts.
6. **After a force quit**: the script ends Sage with SIGKILL, which leaves its Ollama running, and opens the journal once more. New Ollama and Chat servers replace the old ones, and the entry is still there.
7. **A copy of the dev journal**: Sage opens it past setup and lists every entry and chat.

The script skips step 7 when there is no dev journal it can copy. It also skips it when the dev journal has a lock, has no entries, was made with another `SAGE_MEMORY` setting, or was migrated by a newer Sage.

After each launch, it checks that Sage logged no error. After each quit, it checks that Sage ended without a crash, that both ports are free, and that nothing from the copy still runs.

Two steps use a model, so they run only when you ask:

- `make smoke-local CHAT=1` sends one Chat message and waits for `qwen3.5:9b` to answer it. Automation can’t read the reply, so the script looks for the answered request in Ollama’s log.
- `make smoke-local DREAM=1` runs Dream on the one entry and checks that it wrote a summary. Dream has no time limit, so this can take a few minutes, and the script gives up after 30.

A step whose model isn’t on this Mac prints a `skip` line. So does the embedding check without the embedding model, which Dream needs too. Chat needs `qwen3.5:9b` by that exact name.

With `SAGE_SIGN_IDENTITY` set, the copy is signed with that Developer ID, so the run covers the hardened runtime. It has no provisioning profile, because no profile names its bundle id.

For the first launch only, the copy also allows macOS to load `hide-window.m`, which the hardened runtime would leave out. A release never allows that.

When it ends, passed or failed, the script cleans up:

1. It stops the copy and what it left running, by force when Sage hangs.
2. After a failed run, it prints the last lines of Sage’s log.
3. It deletes the scratch folder, its own build, and the copy’s web storage.

`make package-local` leaves out the agent’s dev modules, so run `npm --prefix agent install` before `make check`.

It doesn’t cover typing and clicking in a window, what Chat says, dictation, Touch ID, the Keychain, or updates. Check those by hand.

`agent/scripts/smoke-local.ts` makes the checks that go through the automation server. `make test` covers the smoke test with three files:

- `agent/scripts/smoke-local.test.ts` tests that script’s helpers.
- `scripts/smoke-local.test.sh` checks that the script stops before it deletes anything when a port is taken, and that it notices a Sage that crashes or hangs on the way out.
- `security-tests/smoke-local-isolated.sh` checks what the script may open, delete, and stop.
