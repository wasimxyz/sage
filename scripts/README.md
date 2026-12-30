# Scripts

These shell scripts do the work behind many of the `make` commands:

- Package, sign, and release the Mac app, and render its icon
- Seed Sage Local and run its smoke test
- Reset and seed the dev app, and capture screenshots
- Upload and download eval reports
- Check for private keywords

Each section names the `make` command that runs them.

The eval runner is TypeScript, and it lives in `agent/scripts/eval/`. The seeding steps live in `agent/scripts/`. The canirun catalog refresh lives in `frontend/scripts/`, as [Models](../docs/models.md#how-recommendations-work) explains.

## Packaging

`make package` builds the app and the speech library, then runs `copy-agent-into-app.sh` with the app and `zig-out/lib/libSageSpeech.dylib`. `zig build package` runs that same script and passes the app path and the library it built.

`make package` builds the real app, which opens your own journal, so it prints a warning when it finishes. It also stops at once when `SAGE_MEMORY` is not `false`. `make package-local` runs the same steps for [Sage Local](#sage-local).

`copy-agent-into-app.sh` finishes the app in this order:

1. It copies the built Chat agent into `Contents/Resources/agent/`.
2. `refuse-packaged-dev-modules.sh` stops the copy when `typescript`, `@types`, `@biomejs`, `ultracite`, or `@vercel/blob` is still installed in the copied agent.
3. It copies `agent/packages/world-encrypted-local` in as a real folder, because npm installs it as a link that points outside the app.
4. `fetch-node.sh` downloads Node.js 24.22.2 once into `third_party/node/`, checks that the download is the expected file, and copies the `node` program and its LICENSE into the app.
5. `fetch-ollama.sh` downloads Ollama 0.40.19 once into `third_party/ollama/`, and checks the archive and its LICENSE against pinned SHA-256 values. It keeps only the arm64 code, and copies the tree into `Contents/Resources/ollama/`.
6. It copies the speech library, `libSageSpeech.dylib`, into `Contents/Frameworks/`, and stops if the library is missing.
7. It sets the microphone text in `Info.plist`.
8. It deletes `NSHumanReadableCopyright` from `Info.plist`.
9. It adds the [app icon](#app-icon) for macOS 26 and later: it copies `assets/Assets.car` into `Contents/Resources/` and sets `CFBundleIconName` to `AppIcon` in `Info.plist`. It stops if `assets/Assets.car` is missing.
10. It checks that the copied Chat channel still allows `zero://app`, the address the packaged app uses to call Chat.
11. It runs `sign-app.sh`, so the copy still opens. This comes last, because a change to the app after it breaks the seal.

Why three of these steps are there:

- **The speech library**: Sage loads it from `Contents/Frameworks/` at run time for [dictation](../docs/dictation.md), and the Sage executable never links it.
- **The microphone text**: `native package` writes its own `NSMicrophoneUsageDescription`, which says “recording”. The script replaces it, or adds the key if it is missing, with “Sage listens only while you dictate. Audio stays on this Mac and is never saved.”
- **The copyright line**: `native package` fills it with the `description` in `app.json`. The About window already shows that description, so the same text appeared twice.

`make test` runs `security-tests/dictation-no-audio.test.ts`. It checks that the microphone text and the library copy come before `sign-app.sh`, and that the text matches the one `build.zig` gives the dev build.

`make package-archive` runs `make package`, then `make release-archive`. That runs these scripts in order on the app that already contains the Chat agent and Node.js:

1. `sign-app.sh` signs the app again, with the Developer ID when `SAGE_SIGN_IDENTITY` is set.
2. `notarize.sh` notarizes the app and staples its ticket.
3. `archive-packaged-app.sh` builds `zig-out/package/Sage-<version>-macos.dmg`. With `SAGE_SIGN_IDENTITY` set, it also signs the DMG and runs `notarize.sh` on it.
4. `update-archive-packaged-app.sh` builds `zig-out/package/Sage-<version>-macos-update.zip`, the file installed copies download. It stands in for `native package --update-archive`, which zips the app before the Chat agent is copied in. It refuses an app with no Chat agent or Node.js, with no executable `Resources/ollama/ollama`, or with no `Contents/Frameworks/libSageSpeech.dylib`.
5. `check-signed-app.sh` checks the result.

Without `SAGE_SIGN_IDENTITY`, the app stays ad hoc, and steps 2 and 5 skip.

### Signing and notarizing

`sign-app.sh` signs a finished app. With no `SAGE_SIGN_IDENTITY`, it signs ad hoc, as every local build does. With a Developer ID Application identity there, it signs each piece of code from the inside out and never passes `--deep`, as Apple asks:

- **Libraries**: `libSageSpeech.dylib`, Ollama’s MLX libraries, and the `.node` file in the agent get a secure timestamp and nothing else.
- **Programs**: Node.js and the programs at the top of `Contents/Resources/ollama/` also get the hardened runtime and an identifier made from the bundle id. Node.js gets `entitlements/node.plist` too, which allows only its JIT.
- **The app**: signed last, with the hardened runtime and `entitlements/sage.plist`, which allows only the microphone.

`sign-app.sh` stops on any other program, even in an ad hoc build, so `make package-local` finds a new one long before a release does.

Apple’s bundle layout puts programs in `Contents/MacOS` or `Contents/Helpers` and libraries in `Contents/Frameworks`. Ollama’s tree needs its subfolders, so Sage keeps Node.js and Ollama in `Contents/Resources`, as Ollama’s own notarized app does.

When `profiles/` (or `SAGE_PROFILE_DIR`) has a profile named after the app’s bundle id, a Developer ID build also does this:

1. It checks the profile with `check-profile.sh`.
2. It signs a scratch file, to learn which team and certificate the identity signs with.
3. If that team isn’t the profile’s, it leaves the profile out and signs the app as if there were none.
4. If the profile doesn’t list that certificate, it stops before it signs any of the app.
5. It writes the profile to `Contents/embedded.provisionprofile` as a new file, so the copy doesn’t get the quarantine attribute a browser gave the download.
6. It signs the app with `sage.plist` plus three Keychain entitlements: the application identifier, the team, and one Keychain access group, `TEAM.<bundle id>`.
7. It checks the signed app with `check-profile.sh`.

A Developer ID build with no profile, or with one for another team, signs the app with only `sage.plist` and carries no profile. An ad hoc build carries no profile and gets no entitlements. macOS won’t open an app that claims the Keychain entitlements without a profile that allows them.

`check-profile.sh PROFILE BUNDLE_ID [APP]` refuses a profile that:

- Apple didn’t sign, or that changed since
- isn’t for exactly `TEAM.BUNDLE_ID`
- doesn’t allow that Keychain access group
- isn’t a Developer ID profile for macOS
- expires in under five years

With an app, it also checks that the app carries that exact profile, that a certificate the profile lists signed it, and that it claims no other entitlements. With `--signer FILE` in place of the app, the one other check is that a certificate the profile lists signed that file.

[Releasing Sage](../docs/release.md#the-provisioning-profiles) explains the profiles.

`notarize.sh` sends a signed `.app` or DMG to Apple’s notary service, then staples the ticket to it. It reads `SAGE_NOTARY_PROFILE`, a notarytool Keychain profile, or the `SAGE_NOTARY_KEY`, `SAGE_NOTARY_KEY_ID`, and `SAGE_NOTARY_ISSUER` that the release workflow sets. It prints Apple’s log for every submission.

Apple can’t staple a ZIP, so for an app, `notarize.sh` uploads a ZIP and staples the app itself. It runs `syspolicy_check notary-submission` first, which runs the notary service’s checks before the long upload. That check warns about each file of code in `Contents/Resources`, so `notarize.sh` stops only on a finding worse than a warning.

On GitHub’s macOS runners, that check also gives an “Internal Xprotect Error” for any app, even a small signed one, and a Mac doesn’t. That means the check itself failed, so `notarize.sh` doesn’t stop on it, and the notary service still runs its own malware scan.

On macOS 27.2.1, the check also says “Gatekeeper rejected this file” for any app that isn’t notarized yet, which is every app `notarize.sh` sends. So `notarize.sh` asks Gatekeeper for its reason with `spctl`, and goes on only when it is “Unnotarized Developer ID”. On that macOS, an app signed without the hardened runtime or a secure timestamp gives the same answer, so only the notary service finds those, after the upload.

`notarize.sh` stops on every other finding worse than a warning.

`check-signed-app.sh` checks that Gatekeeper accepts the app and the DMG as notarized, and that the app in the update ZIP carries its ticket. It also runs the signature check the updater runs on a download, with the app’s own team. Last, it runs `check-profile.sh` on the app and on the app in the ZIP, with the checkout’s profile.

`unpack-app.sh` runs only in the release workflow’s sign job, before the certificate is imported. It unpacks the app the build job packed, and stops if the tar holds anything but `Sage.app` or a link in the app points outside it or to nothing. `codesign` writes through links, so such a link could change files on the runner while the key is loaded.

`import-signing-certificate.sh` runs only in the release workflow’s sign job, on a runner that installs no npm package. It puts the certificate in a temporary keychain and writes the notary key beside it, as [Releasing Sage](../docs/release.md#signing-and-notarization) explains.

`make test` runs `security-tests/signing.test.ts`, which checks that:

- the two entitlements files hold only what they should
- Developer ID signing uses a timestamp and never `--deep`
- only a build whose profile and identity pass `check-profile.sh`, Apple’s signature included, gets the Keychain entitlements
- both committed profiles have the right app id and team, list no devices, and don’t expire in under five years
- the release workflow signs in a job that installs no npm package, even in the scripts it runs
- the update ZIP is made from the notarized app
- third-party actions are pinned to a commit

It also runs these tests, which skip on Linux:

- `sign-app.test.sh` runs `sign-app.sh` on a fake app with a stub `codesign`. It tries the app with and without a fixture profile, with an identity from another team, and with a certificate the profile doesn’t list.
- `check-profile.test.sh` gives `check-profile.sh` fixture profiles and apps that would stop Sage from opening. It also checks the committed Sage Local profile, and a copy with one byte changed, with the real `security` command.
- `unpack-app.test.sh` gives `unpack-app.sh` tars that try to reach outside the app.
- `notarize.test.sh` runs `notarize.sh` with a stub `syspolicy_check` that prints what a runner and a Mac gave, and stub Gatekeeper and notary tools.

`zig build package` runs `update-archive-packaged-app.sh` itself when `app.json` has an `updates` block.

`fetch-ollama.sh` with no argument fills the same cache and prints the path of the binary. `make dev` and `make seed-dev` pass that path to Sage as `SAGE_OLLAMA_PATH`. The eval runner runs the script itself and does the same, and also uses that copy for its pulls.

Only a development build, as [The launch environment](../docs/architecture.md#the-launch-environment) defines it, runs that copy, on port 11436.

`make dev` also passes `SAGE_SPEECH_LIB_PATH`, the path of the speech library the build installed in `zig-out/lib/`. Every build that isn’t a development build ignores that variable, and a packaged app loads its own copy.

Building the speech library needs the macOS 26 SDK. The release workflow, `.github/workflows/release.yml`, runs on `macos-26` and stops early when the SDK is older. `native check` and `native test` do not build the library, so the macOS job in `ci.yml` compiles it in a step of its own.

On a Mac without that SDK, run the dev app with `make dev MEMORY_FLAG="-Dmemory=false -Dspeech=false"`. Sage then has no mic. `make package` and `make package-local` can’t work without the library, because `copy-agent-into-app.sh` stops when it is missing.

## App icon

Sage’s icon is a white leaf on a blue background, or on navy for dark mode. Its files are in `assets/`:

- `AppIcon.icns`: the light icon at every size. `app.json` lists it, so `native package` ships it as it is. macOS 15 and older show it, and `make dev` shows it in the Dock.
- `AppIcon.icon`: the Icon Composer source, with the leaf and two backgrounds, `sky-day.png` and `sky-night.png`. Icon Composer comes with Xcode.
- `Assets.car`: `AppIcon.icon` compiled. macOS 26 and later show it in place of `AppIcon.icns`. They show the navy icon when **Icon & widget style** in System Settings > Appearance is Dark.

`make app-icon` runs `render-app-icon.sh`, which builds all three:

1. It draws `scripts/app-icon.html` in headless Chrome.
2. It writes `AppIcon.icns` and the two backgrounds in `AppIcon.icon`.
3. It compiles `Assets.car` with Xcode’s `actool`.

The leaf, `AppIcon.icon/Assets/leaf.svg`, is written by hand.

The script needs Google Chrome and Xcode 26 or later. Run it after you change the page or `AppIcon.icon`, and commit what it writes. Packaging only copies `Assets.car`, so it needs neither.

## Sage Local

`make package-local` builds Sage Local, a packaged app that stays apart from your installed Sage. Use it to try a change in a packaged app. Never open the app that `make package` builds for that, because it opens your own journal and its Keychain item.

Sage Local differs from the real app in these ways:

- **Name**: the app is `zig-out/local/Sage Local.app`, with the bundle id `com.wasimxyz.sage-local`. The menu bar, About, Hide, and Quit say “Sage Local”, and the window title stays “Sage”.
- **Data**: the journal is in `~/Library/Application Support/com.wasimxyz.sage-local`. The Keychain item and macOS’s web storage use the same id. Every worktree’s Sage Local shares them.
- **Ports**: Sage Local runs Ollama on 11437 and Chat on 2002. [Builds](../docs/architecture.md#builds) lists the ports of every build.
- **Updates**: it has no update feed. It checks nothing at launch and has no **Check for updates** item, so an update can never swap it for the real app.
- **Models**: it uses `~/.ollama/models`, as every Sage does. Deleting a model in Sage Local deletes it for every copy.

The recipe runs the `package` steps with `-Dlocal=true` and `-Dinstall-prefix` set to `zig-out/local`. Then it sets the bundle id and the two names in `Info.plist` with PlistBuddy. That must come before `copy-agent-into-app.sh`, which signs the app, because editing the plist after it breaks the seal.

`zig-out/bin` and `zig-out/package` stay as they are. `SAGE_MEMORY=true make package-local` builds with Memory on.

### Seeding Sage Local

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

If memory is on in the dev journal, build Sage Local with `SAGE_MEMORY=true` too. A Sage Local without memory deletes the copy’s chats and memories at the first unlock, as [Memories](../docs/agent/memories.md#turning-memory-on) explains.

A few things to know when you run more than one copy:

- Quit one worktree’s Sage Local before you open another’s. They share the ports and the journal.
- A newer worktree’s Sage Local may migrate the shared journal. An older one then quits at launch. Run `make seed-local` to give it a fresh copy, after `make seed-dev` if a newer `make dev` migrated the dev journal too.
- Each rebuild is signed again, so macOS asks again for the microphone and may ask for access to the login keychain.

`make test` runs `scripts/seed-local.test.sh`. It runs the script against a fake `HOME`, with stubs for `lsof`, `ps`, `security`, and `getconf`, and checks that:

- each refusal deletes nothing
- a run replaces only Sage Local’s data and its one Keychain item
- Touch ID goes off only in an encrypted copy
- the dev journal copies with the dev app open or closed
- it can run twice in a row

`security-tests/package-local-isolated.sh` checks the recipe and what the script names.

### Smoke test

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

## Releasing

`release-version.sh` checks that every version in the repo matches `app.json`: `build.zig.zon`, each `package.json`, and the root entries of each `package-lock.json`. `make check` runs it with no arguments.

The release workflow runs it with the pushed tag, which must be `v<version>` or `v<version>-rc.<n>`, and takes the version and prerelease flag from its output. [Releasing Sage](../docs/release.md) has the full steps.

`make test` runs `release-version.test.sh`, which checks the script against a copy of those files.

## Test output

`make test` runs its test groups at once, each command through `held-output.sh`. The script holds a command’s output until the command ends. Then it prints a `==>` line with the command, its exit code, and its run time, followed by the output.

It exits with the command’s own exit code, so a failing test still fails `make test`. `make test` runs `held-output.test.sh`, which checks that.

## Private keywords

`make check-private-keywords` runs `private-keywords.sh`, and `make check` and `make test` run it too. It fails when a word or phrase from your `.private-keywords` file shows up in what a push would send:

- The files on disk that git tracks or doesn’t ignore, and staged changes
- Their paths
- Each commit on this branch that no remote has yet: its message, and the files it adds or changes

`.private-keywords` sits at the repo root, and `.gitignore` keeps it out of git. Save it as UTF-8, with one keyword per line. The check skips blank lines and lines that start with `#`.

Each keyword matches as a whole word or phrase in any case, accented letters included. A letter, digit, or underscore on either side stops a match, so `Sam` matches `Sam’s` and `sam-notes.md`, but not `same` or `SamNotes`.

- A worktree without its own copy uses the one in the main checkout.
- With no file, as in CI and a fresh clone, the check passes and says it skipped. It does the same outside a git checkout.
- If git tracks the file or doesn’t ignore it, or the file isn’t UTF-8, the check fails before it searches. It does the same when a keyword holds `\E`, which `git grep` can’t find.

The report lists paths, line numbers, and commits, and shows each keyword in a path as `***`. It never prints a matching line, and when a keyword would still show, it prints only the count.

Git’s own warnings, such as one about a folder it can’t open, get the same mask. That way a coding agent that runs `make check` doesn’t see your words.

To clear a commit, rewrite it before you push. Text that a remote already has fails the check only while it’s on disk, staged, or in a file that an unpushed commit changes.

It doesn’t search other branches, tags, commits a remote already has, symlink targets, or text inside an image. `make test` runs `private-keywords.test.sh`, which checks the script against throwaway repos and made-up keywords.

## Eval

`make eval` is not a shell script. It runs the TypeScript runner, `agent/scripts/eval/run.ts`, with a sweep file.

The runner gets the pinned Ollama from `fetch-ollama.sh`, and it stops if port 11436 is in use, which `make dev` also uses. A sweep that names a cloud model uses a free port instead.

Only you run it: in a shell that Claude Code opened for an agent, it exits with code 2 before doing anything. It grades Dream and Chat with a cloud judge, writes reports under `agent/evals/reports/`, and then runs `eval-upload.sh` to ask whether to upload them. [Running evals](../docs/evals/running.md) has the options, and [Eval suite internals](../agent/evals/README.md) has the sequence.

`make eval-upload` runs `eval-upload.sh` on its own, to upload reports from an earlier run. On a terminal it shows the reports that are new or changed since their upload and asks first, and the default is no.

When input is not a terminal, it skips the check and the upload. The upload script reads `agent/.env`, then `agent/.env.local`, for the Blob token. A variable already set in the shell keeps its value.

`make eval-download` runs `eval-download.sh`, which copies the uploaded reports back to `agent/evals/reports/`. It reads the Blob token the same way and doesn’t ask first. [Downloading reports](../docs/evals/running.md#downloading-reports) explains which files it replaces.

`make test` runs the runner’s unit tests (`agent/scripts/eval/*.test.ts`), which cover that load order, and the eval security tests in `security-tests/`.

## Resetting the dev app

`make reset-dev` runs `reset-dev.sh`. It deletes what the dev app keeps, so the next `make dev` opens [first-launch setup](../docs/onboarding.md) the way a new user sees it. It never touches the packaged app’s data in `com.wasimxyz.sage`, and the models in `~/.ollama` stay.

The script deletes these:

- `~/Library/Application Support/com.wasimxyz.sage-dev`: `app.db`, `.memory-feature-mode` (the file that says whether the last build had memory on), and window positions
- `agent/.eve/.workflow-data`: the Chat session files `make dev` wrote with earlier eve releases
- `~/Library/WebKit/Sage`, `~/Library/Caches/Sage`, `~/Library/HTTPStorages/Sage`, and `~/Library/HTTPStorages/Sage.binarycookies`: the web view’s local storage and caches
- The `journal-data-key` Keychain item for `com.wasimxyz.sage-dev`: the Touch ID copy of the data key. A dev build has no provisioning profile, so the item lives in the login keychain, as [The Touch ID Keychain mirror](../docs/security/keychain.md#builds-without-a-provisioning-profile) explains

The script refuses to start in these cases:

- A process has the dev `app.db` open, or the Chat agent answers on port 2000. Quit Sage and stop `make dev` first.
- Input is not a terminal and `YES=1` is not set.

Otherwise it lists what it found and asks first, and the default is no. `make reset-dev YES=1` skips the question.

The script ignores `SAGE_DATA_DIR`, so it never deletes a folder the environment names. It keeps no backup, so copy the data folder first if you want to keep a dev journal.

When you say no, the script exits 0. Set `RESET_DEV_DECLINED_STATUS` to change that status, so `seed-dev.sh` can tell a declined reset from one that ran.

`make test` runs `reset-dev.test.sh`. It runs the script against a temporary home folder, with stand-ins for `lsof`, `curl`, and `security`.

## Seeding the dev app

`make seed-dev` runs `seed-dev.sh`. It resets the dev app and fills its journal with sample entries, so the next `make dev` has entries in the Journal tab. It never touches the packaged app’s data, and the models in `~/.ollama` stay.

It does not run Dream or start a chat. Run those by hand, or use `CHATS=1`, as [Seeding chats](#seeding-chats) explains. `make screenshots` captures a copy of the seeded journal, as [Screenshots](#screenshots) explains.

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

### Steps

The script runs these steps in order and stops at the first failure:

1. It reads every seed file and works out the dates. A file with no title, a bad date, or an empty body stops the script before it builds or deletes anything. It prints how far the dates move.
2. It builds an automation binary under `zig-out/seed`, so `zig-out/bin/Sage` stays a normal build. `SAGE_MEMORY=true make seed-dev` builds it with memory on, to match `SAGE_MEMORY=true make dev`.
3. It runs `reset-dev.sh`, which asks first and refuses while the dev app or the Chat agent is running. If you say no, the script stops and nothing is deleted. `make seed-dev YES=1` skips the question.
4. It starts the binary as the dev app, from a scratch folder with a blank page. It gives the app the Chat sessions folder `make dev` uses, so the app can finish switching memory off.
5. It saves each entry through `journal.save`, as `make eval` does. Word counts match what Import saves for the same file.
6. It stops Sage, then deletes the scratch folder and `zig-out/seed`.

Because of the reset, a second run replaces the entries instead of adding them again.

The new journal has no lock and no encryption. It has entries, so the next `make dev` skips setup, as [First-launch setup](../docs/onboarding.md#when-setup-shows) explains. Run `make reset-dev` to see setup again.

When `make dev` loads the entries, Sage embeds them, as [The journal](../docs/journal.md#writing-and-saving) explains. Start Dream from the sidebar to write summaries and memories.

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

## Screenshots

`make screenshots` runs `screenshots.sh`. It captures the packaged app’s screens in light and dark, for the website and the docs. The app runs on a copy of the dev journal that `make seed-dev CHATS=1` fills, so each seeded entry and chat gets its own shot.

It saves one PNG per screen and appearance in `zig-out/screenshots/`, such as `chat-1-show-up-as-awkward-instead-of-silent-dark.png`. `make screenshots OUT=/path/to/folder` saves them somewhere else. It never opens your own journal.

The shots are the five setup steps, a new chat, every entry, every chat, four of the six Settings tabs (Agent, Models, Data, and Security), and the lock screen. The window is 1280 by 800 points, so the files are 2560 by 1600 on a Retina display.

An entry’s file is `entry-<id>-<title>`, and a chat’s is `chat-<id>-<title>`. The title is in lowercase words joined by dashes, cut after the last whole word that fits in 40 characters.

The page is zoomed 10% in the copy the script drives, so every element looks a little larger. Your own Sage is never zoomed. The shots have no shadow, and the corners outside the window are clear.

### What it needs

- **A seeded dev journal**: run `make seed-dev CHATS=1` first. The dev app can be open or closed. The script stops in two cases:
  - The copy of `~/Library/Application Support/com.wasimxyz.sage-dev/app.db` has no entry or no chat.
  - The dev journal has a password or encryption, since the copy can’t unlock without the dev app’s Keychain item.
- **Screen Recording access**: the terminal you run it in needs it. Without it, `screencapture` saves only the desktop, so the script checks first. If access is off, macOS asks for it, and you run the script again after you restart the terminal.
- **No other Sage running**: the copy it builds is a packaged app, so it uses ports 11435 and 2001, as your installed Sage does. The script stops if either port is in use. A Sage Local on ports 11437 and 2002 can stay open.
- **Sage’s two models**: `nomic-embed-text` and `qwen3.5:9b` must already be in `~/.ollama`. Setup’s Local AI step downloads any model that’s missing as soon as it opens, so the script checks first and stops if one is missing. In your own Sage, download `qwen3.5:9b` under Settings > Models and `nomic-embed-text` under Settings > Dream.
- **Hands off**: a Sage window opens, comes to the front, and changes screens by itself for a few minutes. Keep the pointer off it, since a hover changes what the shot shows. If another app comes to the front, the script asks you to click the Sage title bar and waits.

Settings > Models and setup’s Local AI step show the models in `~/.ollama` and this Mac’s chip and memory.

The script ignores `SAGE_EMBED_MODEL` and `SAGE_SUMMARY_MODEL`.

### Steps

1. It checks for Screen Recording access and for the dev journal, before the long build.
2. It builds a packaged app the way `make package` does, with automation on and memory off, under `zig-out/screenshots-build`. `zig-out/bin` and `zig-out/package` stay as they are.
   - Before the copy script signs the app, it changes the bundle id to `com.wasimxyz.sage.screenshots`. That keeps the copy’s web storage apart from your app’s.
   - Automation builds don’t check for updates at launch, so no update sheet covers the window.
   - Packaging leaves out the agent’s dev modules, so the script installs them again.
3. It copies the dev journal into a scratch folder with `sqlite3 -readonly` and `.backup`, which reads one consistent state even while the dev app is open. When the dev app is closed, it adds `immutable=1`, as [Seeding Sage Local](#seeding-sage-local) explains. `.memory-feature-mode` comes too.
4. It changes two things in the copy only:
   - It clears each chat’s Chat session. The copy’s Chat agent doesn’t have the dev app’s sessions, and a chat without one opens as its saved transcript.
   - It marks setup as left half done at Welcome. Sage skips setup for a journal with entries, and won’t reopen setup once it is done.
5. It starts the app with `SAGE_DATA_DIR` set to the copy. The window’s saved size and place live there too, so the script writes a 1280 by 800 frame there first. `native automate resize` resizes a canvas, not the window.
6. `agent/scripts/screenshots.ts` drives the app through the automation server:
   1. It checks that the copy has no password, waits for the copy’s local AI to start, and checks that both models are installed.
   2. It lists the entries with `journal.list` and the chats with `chat.list`.
   3. It zooms the page to 110% with `app.zoom:110`.
   4. It captures each setup step, saving the step with `onboarding.save` and reloading the page.
   5. It finishes setup, turns the reminders off, and waits for Sage to embed anything the dev journal had not embedded yet.
   6. It captures a new chat, each entry, each chat, and Settings. It opens each one by its id, and never saves an entry or a chat.
   7. It sets a random password, turns Touch ID on, and captures Settings > Security. Then it locks the app and captures the lock screen.
7. It stops Sage and anything the copy left running. Ollama and Chat run apart from Sage, so a copy that crashes would leave them on ports 11435 and 2001.
8. It deletes the scratch folder with the copy, the build, and the copy’s web storage and caches under `~/Library` and `/var/folders`.

Step 7 uses `stop-copy-processes.sh`, as `make smoke-local` does. It stops only processes whose program sits inside the copy’s `Sage.app`, and none at all if it finds more than 10.

The password and Touch ID go on the copy, never the dev journal. Encryption stays off, so no data key goes in the Keychain.

A journal in `SAGE_DATA_DIR` keeps its Touch ID key under a Keychain service of its own, so the copy can’t reach the item your own Sage uses. [The Keychain item](../docs/security/keychain.md#the-keychain-item) explains it. The script still never turns Touch ID or the lock off.

### Opening a screen

The automation server can’t click in the web view, so automation builds take three more commands:

- `native automate native-command app.route:<route>` opens a screen and clears focus, so no caret shows. Sending the same route again only clears focus.
- `native automate native-command app.appearance:light` or `app.appearance:dark` holds the app in that appearance, whatever the system uses.
- `native automate native-command app.zoom:<percent>` zooms the page, as View > Zoom In does, with a whole percent from 50 to 200, such as `app.zoom:110`. The window keeps its size. The page lays out in fewer CSS pixels, and the traffic lights move to match its title bar.

The route is the hash route with dots for slashes, such as `app.route:chat.3` for `#/chat/3` or `app.route:settings.models`. The automation server refuses a command name with a slash in it.

`src/main.zig` handles these commands only when the build has automation on, so the Sage you install ignores them. The automation server reports a command it refuses only as an `error event` line in its snapshot, so the script checks for one after each command.

Before that check, it sends `app.sync`, a name Sage does nothing with, and waits for the command queue to empty. The server takes one command per frame and writes that frame’s snapshot before it takes the next, so by then the snapshot shows any error from the first command. [Testing the lock and encryption](../docs/security/testing.md#driving-a-running-app) has more on the automation server.

The automation server keeps only the last bridge answer, in `bridge-response.txt`.

The page makes its own bridge calls, such as Dream’s poll of `dream.status`, and one can write over an answer before the script reads it. So the script sends a command again only when repeating it changes nothing, such as `embeddings.pending`. A first password can’t be set twice, so when that answer is lost, the script asks `lock.status` instead.

To change the entries and chats in the shots, change the seed and run `make seed-dev CHATS=1` again. To change the other shots, edit the lists at the top of `agent/scripts/screenshots.ts`.

`make test` runs `security-tests/screenshots-isolated.sh`. It checks that the script:

- keeps the journal in a scratch folder, and never names your app’s folder
- changes the bundle id before signing, and builds only under `zig-out/screenshots-build`
- only reads the dev journal, copies it before Sage starts, and runs `sqlite3` only on the copy otherwise
- never saves or deletes an entry or a chat, never turns Touch ID or the lock off, and never downloads a model
- stops what the copy started before it deletes the build

`make test` also runs `agent/scripts/screenshots.test.ts`, which checks the shot list and the file names.

## Dictation voice test

`dictation-spike/` holds the test that picks the speech engine for dictation. It runs your own recorded clips through Apple’s SpeechAnalyzer and NVIDIA Parakeet, then scores accuracy and how fast text shows up.

No `make` command runs it. Its [README](dictation-spike/README.md) has the steps.
