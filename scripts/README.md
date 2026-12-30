# Scripts

These shell scripts do the work behind many of the `make` commands:

- Package, sign, and release the Mac app, and render its icon
- Capture screenshots
- Upload and download eval reports
- Check for private keywords

Each section names the `make` command that runs them. Three groups of scripts have pages of their own:

- [Signing and notarization](../docs/signing.md): the signing scripts
- [Sage Local](../docs/sage-local.md): seeding Sage Local, and the smoke test
- [Sample data](../docs/sample-data.md): seeding and resetting the dev app

The eval runner is TypeScript, and it lives in `agent/scripts/eval/`. The seeding steps live in `agent/scripts/`. The canirun catalog refresh lives in `frontend/scripts/`, as [Models](../docs/models.md#how-recommendations-work) explains.

## Packaging

`make package` builds the app and the speech library, then runs `copy-agent-into-app.sh` with the app and `zig-out/lib/libSageSpeech.dylib`. `zig build package` runs that same script and passes the app path and the library it built.

`make package` builds the real app, which opens your own journal, so it prints a warning when it finishes. It also stops at once when `SAGE_MEMORY` is not `false`. `make package-local` runs the same steps for [Sage Local](../docs/sage-local.md).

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

Without `SAGE_SIGN_IDENTITY`, the app stays ad hoc, and steps 2 and 5 skip. [Signing and notarization](../docs/signing.md#what-each-script-does) explains what the signing scripts do.

`zig build package` runs `update-archive-packaged-app.sh` itself when `app.json` has an `updates` block.

### The Ollama and speech files

`fetch-ollama.sh` with no argument fills `third_party/ollama/` and prints the path of the binary. `make dev` and `make seed-dev` pass that path to Sage as `SAGE_OLLAMA_PATH`. The eval runner runs the script itself and does the same, and also uses that copy for its pulls.

Only a development build, as [The launch environment](../docs/architecture.md#the-launch-environment) defines it, runs that copy, on port 11436.

`make dev` also passes `SAGE_SPEECH_LIB_PATH`, the path of the speech library the build installed in `zig-out/lib/`. Every build that isn’t a development build ignores that variable, and a packaged app loads its own copy.

Building the speech library needs the macOS 26 SDK. The release workflow, `.github/workflows/release.yml`, runs on `macos-26` and stops early when the SDK is older. `native check` and `native test` do not build the library, so the macOS job in `ci.yml` compiles it in a step of its own.

On a Mac without that SDK, `make package` and `make package-local` can’t work, because `copy-agent-into-app.sh` stops when the library is missing. The dev app can run without it, as [Developing Sage](../docs/development.md#what-you-need) explains.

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
3. It copies the dev journal into a scratch folder with `sqlite3 -readonly` and `.backup`, which reads one consistent state even while the dev app is open. When the dev app is closed, it adds `immutable=1`, as [Seeding Sage Local](../docs/sage-local.md#seeding-sage-local) explains. `.memory-feature-mode` comes too.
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
