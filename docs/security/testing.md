# Testing the lock and encryption

This page explains how the lock and encryption are tested: the unit suite, the security tests, and the automation server that drives a running app. Read it before you write a smoke test.

## What `make test` runs

`make test` runs every suite that needs no Ollama:

- The Zig tests, against an in-memory SQLite database with no window
- The frontend unit tests in `frontend/src/lib/`
- The agent tests:
  - The eval fixtures
  - The eval runner in `agent/scripts/eval/`, including the order it loads settings in
  - Scripts such as the dev auth hook
  - The encrypted session storage in `agent/packages/world-encrypted-local`
- The eval dashboard unit tests in `eval-dashboard/lib/reports/`
- The script tests, `scripts/*.test.sh`
- The security tests in `security-tests/`
- The private keyword check

`make check` runs the private keyword check, checks the pinned Native SDK CLI version and the release versions, and validates `app.json`. Then it runs the lint and type checks for the frontend, the agent, and the eval dashboard.

The private keyword check fails when a word from your gitignored `.private-keywords` file shows up in the repo or in a commit no remote has yet. Its report shows only where each one is. [Scripts](../../scripts/README.md#private-keywords) has the details.

## The Zig suite

The Zig tests run in several processes at once. Each process keeps the test rig’s Touch ID key under its own Keychain service, so two tests never share one Keychain item.

The tests wrap keys and hash passwords with the cheapest Argon2id settings, so they stay fast. Sage itself always uses OWASP’s settings, which a Zig test pins. A password slot, a recovery slot, and a password hash written with those settings still unlock in the tests, because each one stores the settings it was made with.

The Zig tests cover:

- **The vault**: wrapping the data key, both key slots, recovery key input, tampered or moved ciphertext, and the password length rule
- **Wrong guesses**: five free, then a five-second wait that survives a relaunch and never grows
- **Changing the lock**: each change below, with the file rebuild after it
  - Changing or removing the password, and setting a first one
  - Turning Touch ID on with a password set
  - Each Touch ID prompt that gates a change
- **Recovery**: unlocking with the recovery key, the rotate flag across relaunches, and replacing the key
- **The Keychain copy**: a fake keychain drives each path in `src/keychain.zig`
  - Both keychains, and the read order
  - A wrong login copy beside a good stronger one
  - Each failed step of a move
- **The Keychain copy in the app**:
  - The key check, and a stale or damaged one
  - A key tried on every kind of encrypted field
  - A missing or wrong copy at Touch ID unlock
  - A password unlock that stores a missing copy
  - A launch that deletes a copy that Touch ID being off rules out
- **Crashes and retries**:
  - An enable or disable cut off mid-rewrite, with and without a key slot
  - A disable that meets a damaged field, and one that an older Sage left half done
  - A file rebuild that fails, then succeeds
- **Whether encryption is on**:
  - A missing or changed settings row, and a journal with no key slot left
  - A damaged or edited field
  - A password hash that is missing or is not a hash
  - A request to turn encryption off that is old or that the data key does not open
  - Each kind of journal with encryption off, which still opens
- **Locked refusals**: the commands that refuse while locked or while a rewrite is pending, the Chat token, and the packaged Chat server waiting for unlock
- **Session locks and idle time**:
  - Clearing the journal key and world key
  - Dropping an entry save or a chat save that has not finished
  - The wait for the page to save, and the lock at sleep that does not wait
  - The idle timeout values
- **The bundled Ollama**: finding the binary, its environment, the leftover-server check, each build’s ports, the start errors, and unloading models on lock
- **Dictation**: a fake engine and microphone drive these
  - The audio ring and the window events
  - The stop reasons, and the idle and display holds
  - The model state and the speech library lookup
  - Tidy’s checks on the model’s reply
- **The launch environment**: an app bundle and a release build ignore the variables `make dev` and `make eval` set, or refuse to start in dev mode
- **Export and data folders**: export writing only to the picked folder, and a `SAGE_DATA_DIR` journal keeping its own Keychain service

The test names in `src/` give the full list.

### The search timing test

One test, `search-bench` in `src/journal.zig`, builds a journal of 5,000 entries and 2,000 chat messages with encryption on, and times Chat’s searches over it. It is skipped unless `SAGE_SEARCH_BENCH` is set, and a Debug build says little, so run it in an optimized build:

```sh
SAGE_SEARCH_BENCH=1 SAGE_SEARCH_BENCH_OUT=/tmp/search-bench.txt make test-zig \
  NATIVE_TEST_FLAGS="-Doptimize=ReleaseSafe -Dtest-shards=1 -Dtest-filter=search-bench"
```

`-Dtest-filter` runs only the tests whose name holds that text. Use `-Doptimize=ReleaseSafe` for the build Sage ships, and `ReleaseFast` for the fastest one. The test prints each time to its output, and writes the same lines to the file `SAGE_SEARCH_BENCH_OUT` names.

If one search of entries takes more than about 150 ms on the loop thread, the next step is a cached index, which Sage does not have.

## The security tests

`security-tests/` holds small tests that check a security rule still holds, most of them by reading source files and scripts. `make test` runs them all. A few bullets also name a script test, `scripts/*.test.sh`, that checks the same rule.

- **Chat token** (`eve-auth-admits-everyone.test.ts`, `cancel-session-no-token.test.ts`): Chat routes, the workflow routes, and cancelling a session all need the agent-server token, and health stays public. Sage gives the job runner its `127.0.0.1` address, and the token goes to no other host (`sidecar-env-passthrough.test.ts`).
- **Chat readiness** (`chat-standin-health.test.ts`): a program on port 2001 that answers health cannot make Chat ready unless Sage started its own server.
- **Chat’s port** (`chat-listener.test.ts`):
  - The web view can’t reach the port, and a packaged page never gets the token.
  - Sage sends the page’s requests and its own session controls through one function. It checks that the Chat server Sage started holds the port before and after it connects.
  - Sage sends each request once, and locking or quitting stops the replies.
  - Each Chat server gets a token of its own.
  - A message never waits for the server, and one that is too long for the bridge stays in the box.
- **Local models** (`ollama-env.test.ts`, `sidecar-env-passthrough.test.ts`): the Chat agent pins Ollama to `127.0.0.1` and to the port Sage sets. Packaged Chat does not copy Sage’s environment, and the bundled Ollama server gets only its own `OLLAMA_*` settings.
- **Ollama’s port** (`ollama-listener.test.ts`): every Ollama call in `src/ollama.zig` opens its connection in one function, which checks that Sage’s own server holds the port before and after it connects. Only `SAGE_EVAL_OLLAMA_PORT` in an automation build turns that off, and packaged Chat makes the same check.
- **The save before a lock** (`lock-save-wait.test.ts`): Sage waits at most one second for the page to save, and never without a clock that ends the wait. The clock starts before Sage asks the page. When the Mac goes to sleep, Sage does not ask or wait.
- **Context length** (`context-length-uncapped.test.ts`): a request cannot raise the context length above the picker maximum.
- **Argon2 settings** (`argon2-shipping-settings.test.ts`): only a test build picks the cheap Argon2id settings. Sage wraps every new slot and hashes every new password with OWASP’s, and opens a slot or checks a password with the settings stored with it. Any other Argon2 call outside the tests fails the check.
- **Web view** (`csp.test.ts`, `export-dest.test.ts`): the page allows no inline script and connects only to itself and the Vite server, and export writes only to the folder you picked.
- **Launch environment** (`launch-environment.test.ts`): `src/launch.zig` alone reads `NATIVE_SDK_MODE`, and only a Debug or automation build outside an app bundle follows it. The Vite origin, the page address, the token file, and the agent server’s caller check all depend on its answer. So do `SAGE_OLLAMA_PATH`, `SAGE_SPEECH_LIB_PATH`, and `SAGE_DEV_EVE_WORKFLOW_DIR`.
- **Packaging** (`copy-agent-target.test.ts`, `agent-dev-modules.sh`): the copy targets `Sage.app`, and the bundle ships no dev modules, whether `make package` or `make package-local` built it.
- **Sage Local** (`package-local-isolated.sh`):
  - `make package-local` builds under `zig-out/local`, sets the bundle id and names before it signs, and never writes to `zig-out/bin` or `zig-out/package`.
  - Its steps match `make package`, and `make package` refuses `SAGE_MEMORY=true`.
  - Every use of Chat’s port in `src/eve_sidecar.zig` follows one constant, so Sage Local never sends its token to 2001.
  - `seed-local.sh` names only Sage Local’s data, reads the dev journal only through a read-only backup, and deletes only paths named for Sage Local.
  - `scripts/seed-local.test.sh` runs that script against a fake `HOME`, with stubs for `lsof`, `ps`, `security`, and `getconf`.
- **Signing** (`signing.test.ts`):
  - The app’s entitlements allow only the microphone, and Node’s allow only its JIT.
  - Developer ID signing gives programs the hardened runtime and every file a secure timestamp. It never signs with `--deep`, and signs the app last.
  - The update ZIP is made from the notarized app.
  - `scripts/sign-app.test.sh` checks that every build, ad hoc too, stops on a program `sign-app.sh` does not know.
- **Provisioning profiles** (`signing.test.ts`):
  - Only a Developer ID build whose profile and identity pass `check-profile.sh`, Apple’s signature included, carries the profile and gets the Keychain entitlements.
  - A release must carry the checkout’s profile.
  - Both committed profiles are Developer ID profiles for Sage’s team and bundle ids that last at least five more years.
- **Profile checks**:
  - `scripts/check-profile.test.sh` refuses a profile with a bad signature, for another app or team, for development, or near its expiry.
  - It also refuses an app that doesn’t carry its profile, was signed by a certificate the profile doesn’t list, or claims another entitlement.
  - It changes one byte of the committed Sage Local profile, and the real `security` command reports a bad signature.
  - `scripts/sign-app.test.sh` checks the app’s entitlements with and without a profile. It also signs with an identity from another team, and with a certificate the profile doesn’t list.
- **Release workflow** (`signing.test.ts`):
  - The build job runs npm, so it gets no secret and a token that can only read. Third-party actions are pinned to a commit.
  - The sign job uses only GitHub’s checkout and artifact actions, and removes the key right after signing. It runs no package manager or Native SDK CLI, even in the scripts it runs.
  - The sign job takes only `Sage.app` from the build, and stops on a link that points outside the app (`scripts/unpack-app.test.sh`).
- **Dictation** (`dictation-no-audio.test.ts`):
  - The web view never uses `getUserMedia`, `MediaRecorder`, or `AudioContext`.
  - The dictation Zig and Swift files write no files, log no text, and open no connection.
  - The audio ring is zeroed, and the speech library zeroes the copies it makes.
  - The microphone text is set before the app is signed.
  - The Sage executable loads the speech library and IOKit at run time. It does not link the Speech framework, which `otool -L` confirms when a build exists.
- **Seeding** (`seed-dev-dev-only.sh`): `make seed-dev` builds its automation binary under `zig-out/seed`, names only the dev app, and reads the seed files and builds before it resets. With `CHATS=1`:
  - It checks the models before the reset.
  - It points the Chat agent at the dev app’s `agent-server.json`.
  - It plays Ben with the local model, never a cloud one.
- **Screenshots** (`screenshots-isolated.sh`):
  - `make screenshots` keeps its journal in a fresh scratch folder and gives its app a bundle id of its own. It builds only under `zig-out/screenshots-build`, and stops what its app started before it deletes the build.
  - The journal is a copy of the dev journal. The script only reads the dev one, with `sqlite3 -readonly`, and never names your own.
  - It never saves or deletes an entry or a chat, never turns Touch ID or the lock off, and never downloads a model.
  - A journal in `SAGE_DATA_DIR` keeps its Touch ID key under a Keychain service of its own.
  - The route, appearance, and zoom commands work only in automation builds.
- **Smoke test** (`smoke-local-isolated.sh`):
  - `make smoke-local` starts its copy of Sage Local only on journals in a fresh scratch folder, gives it a bundle id of its own, and builds only under `zig-out/smoke-build`.
  - It checks and copies the Sage Local that `make package-local` built, and never changes it. It only reads the dev journal.
  - It signals only the Sage it started and programs inside the copy, and stops them before it deletes the build.
  - It never turns a lock or encryption off, asks for Touch ID, deletes an entry or a chat, or downloads or deletes a model.
- **Evals**:
  - `make eval` sends the token to a URL target and refuses `--url` in `ARGS` (`eval-server-token.test.ts`).
  - It leaves no automation binary in `zig-out/bin/` (`eval-leftover-automation.test.ts`).
  - It opens only the throwaway `app.db` (`eval-ignores-data-dir.test.ts`).
  - It refuses to start in a shell an agent opened, `--dry-run` and `--help` included (`eval-refuses-agents.test.ts`).
- **Cloud judge**:
  - The AI Gateway keys reach only the `eve eval` processes, never Sage, `eve dev`, Ollama, or the seed script (`eval-gateway-keys.test.ts`).
  - On the Claude plan, each `claude` process gets no key, token, Claude Code setting, or Sage variable. It runs with no tools, no customizations, and no saved session (`eval-claude-plan.test.ts`).
  - Nothing under `agent/agent/` mentions an eval variable, the eval prompts folder, the gateway, or the Claude plan backend. The runner swaps only `instructions.md` in its copy of the app (`agent-has-no-eval-hooks.test.ts`).
- **Cloud models** (`eval-cloud-standin.test.ts`):
  - Nothing under `agent/agent/`, `src/`, or `frontend/src/` names the stand-in’s code (`cloud-standin`, `cloud-models`) or a cloud model.
  - The stand-in listens only on `127.0.0.1`, and reaches the Claude plan only through `agent/evals/lib/claude-cli.ts`.
  - Only an automation build reads `SAGE_EVAL_OLLAMA_PORT`.
  - Sage and `eve dev` get no credentials with it.

`make test-security` runs everything in `security-tests/`. To run the TypeScript ones alone, use `node --test --experimental-strip-types security-tests/*.test.ts`.

## Driving a running app

Builds made with the automation flag include the Native SDK’s automation server. To make one and start it from the project directory:

```sh
make fe-build
native build -Dautomation=true
scratch="$(mktemp -d)" && SAGE_DATA_DIR="$scratch" ./zig-out/bin/Sage
```

`SAGE_DATA_DIR` gives Sage a new, empty journal in that scratch folder. Without it, this build opens your real journal, with the automation server on.

The build replaces `zig-out/bin/Sage`, so run `make build` afterward for a normal binary. These targets leave that file alone, because each installs its own automation build somewhere else:

- `make eval`: `zig-out/eval-mem0-<pid>` and `zig-out/eval-mem1-<pid>`, one for each memory value, named for the runner’s process
- `make seed-dev`: `zig-out/seed`
- `make screenshots`: `zig-out/screenshots-build`
- `make smoke-local`: `zig-out/smoke-build`

[How a run works](../evals/runs.md#what-a-run-does), [Sample data](../sample-data.md#what-the-script-does), [Scripts](../../scripts/README.md#screenshots), and [Sage Local](../sage-local.md#smoke-test) explain them.

`native build` makes a ReleaseFast binary, so Safari’s Develop menu can’t attach to it. Add `-Dwebview-inspect=true` to inspect the page while you drive it, as [Safari’s Web Inspector](README.md#safaris-web-inspector) explains.

`make eval`, `make screenshots`, and `make smoke-local` set `SAGE_DATA_DIR` too. Sage then keeps the window’s saved size and place in that folder, so they never move the window of the Sage you use. It also keeps the Touch ID key under a Keychain service of its own, as [The Keychain item](keychain.md#the-keychain-item) explains.

Automation builds never check for updates at launch, so no update sheet covers the window a script drives.

The automation server watches `.zig-cache/native-sdk-automation/` under the folder Sage was started from, not the journal’s folder. In a second terminal, call the CLI from that same folder, which is the project directory here:

```sh
native automate wait
native automate snapshot
native automate bridge '{"id":"smoke","command":"lock.status","payload":{}}'
```

To check that a session lock works, turn the lock on with a made-up password, then lock Sage. Do this only on a scratch journal:

```sh
native automate bridge '{"id":"password","command":"lock.setPassword","payload":{"next":"scratch-password"}}'
native automate native-command app.lock
sleep 2
native automate bridge '{"id":"locked","command":"lock.status","payload":{}}'
```

The status response should include `"unlocked":false`. The `sleep` is there because Sage saves the open entry before it locks. When the page is slow to answer, the lock comes up to a second after `app.lock`.

Automation builds also take `app.route:<route>`, which opens a screen such as `app.route:settings.models`, `app.appearance:light` or `app.appearance:dark`, and `app.zoom:<percent>`, which zooms the page, such as `app.zoom:110`. `make screenshots` uses them, as [Scripts](../../scripts/README.md#opening-a-screen) explains. Other builds ignore all three.

## The automation origin

Bridge calls from automation arrive from the origin `zero://inline`. Sage allows that origin only in automation builds, because `src/main.zig` checks the same build flag.

A packaged build allows bridge calls only from `zero://app`, the policy `app.json` lists, and `make dev` also allows the Vite server at `http://127.0.0.1:5173`. An app bundle never allows the Vite server, even one built with automation.

Two things follow:

- A smoke test that drives the bridge needs an automation build. `make smoke-local` swaps one into a copy of Sage Local, as [Sage Local](../sage-local.md#smoke-test) explains.
- A packaged build has no automation server, so the extra origin matches nothing and automation files are ignored.
