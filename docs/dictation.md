# Dictation

This page explains how you dictate into an entry or a Chat message. It covers how dictation starts and stops, where the words go, what it needs from macOS, and how the pieces fit together.

The core is `src/dictation.zig`, and the engine is `src/speech/SageSpeech.swift`. The screen code is `frontend/src/components/dictation-provider.tsx` and `frontend/src/lib/dictation-plugin.ts`.

Dictation is a way to type, not a kind of entry. The words go into the entry like typed text, so saving, search, Dream, and export treat them the same way.

Sage needs macOS 26 or later for it. On an older Mac the mic buttons are hidden.

## Starting and stopping

A mic button sits in the entry header, before the ⋯ menu.

In Chat, it sits in the message box beside the model picker, and only a live conversation has one. ⌘D does the same as the button. It works on Chat and on Journal, which always holds an entry or a new one, and it does nothing on Memories. It waits while a dialog, popover, or menu is open, Settings included, and holding the key does not turn the mic on and off again.

In the entry header, the button reads **Starting…** until the mic is on, **Listening** while you speak, and **Finishing…** while the engine settles the last words. In Chat it has no words. It shows a spinner while it starts or finishes, and a pulsing mic while it listens.

Only one dictation runs at a time, so the other mic is off while one is on. The entry mic is also off while an entry loads.

To stop, press the button or ⌘D again, or press Esc. Esc does not stop dictation when a menu or dialog took it, or when an input method is composing text.

## Where the words go

### In an entry

New words land at the cursor. These cases differ:

- **The title has focus**, or you have not clicked into the body since the entry opened: the words go to the end of the body. They start a new paragraph unless the last one is empty. A first ⌘D never lands at the top of an old entry.
- **You click somewhere else mid-phrase**: the phrase in progress settles where it started, and the next phrase starts at the new cursor.
- **You type while dictating**: the spot moves along with your typing.
- **An input method is composing**: settled words wait until it finishes, and the grey words keep showing.

Dictated words are plain text. They have no marks, so autosave, undo, and search treat them like typing.

### In Chat

Settled words are added to the end of the message box, with the space they need. You press Send as usual.

Sending ends dictation, and grey words that have not settled are not sent. If Dream starts and turns the box off, dictation stops, and the words that settled stay in the box.

## Grey and settled text

Words show in two steps.

Grey words are the engine’s first guess, and they can still change. They appear about a second after you speak. When you pause, the guess settles and turns into normal text, about 1.5s later.

In an entry, grey words are drawn at the cursor and are never part of the entry, so they never reach the saved Markdown. In Chat, they show in a muted line under the message box. The core sends at most the last 1 KiB of grey text, starting with “…” when it cut the start off.

## What stops dictation

These end a session. Each one has a reason, which the core sends in `dictation:stopped`:

- **You stop it** (`user`): the core stops listening at once, lets the engine finish what it already heard, and sends those words. The grey words become normal text. This takes about 0.1s.

  If the engine has not settled after 8s, the session ends as `engine_failed` instead, so you are told that words may be missing.
- **You leave** (`discarded`): you open another entry, start a new one, delete the entry, or go to Chat, Memories, or Settings. In Chat, it is sending a message, opening another chat, or leaving Chat. The session ends at once.
- **Sage locks** (`locked`): this covers the lock, the idle lock, **Sage > Lock**, the Mac or display going to sleep, and the screen saver starting. These stop dictation even when the lock is off. [The app lock](security/lock.md#dictation-and-the-lock) has the rest.
- **Sage quits** (`quit`). Dictation into an entry ends as `discarded` instead, because the page settles the words and saves the entry before the quit.
- **The mic cannot be used**: `denied` when you refuse access, `no_input` when there is no working mic, and `input_lost` when a started mic sends no sound for 2s. That can happen when you connect AirPods or the Mac wakes. The Native SDK does not report these changes, so Sage watches for them.
- **The engine fails** (`engine_failed`): it stopped, it fell a minute behind the sound it was given, or it did not settle within 8s of a Stop.

What happens to grey words depends on the reason:

- **In an entry**, the page puts the grey words in as normal text for every reason it hears about. When you leave, they are in the entry before the save that goes with leaving. A grey tail that was cut at 1 KiB keeps its “…” and loses its start.
- **In Chat**, grey words are kept for every reason except leaving, where they are dropped. Words that settled stay in the box.
- **When Sage locks or quits**, the core drops any words it has not sent yet. The page first puts the grey words it has into the entry and saves it, as [Saving before a lock](security/lock.md#saving-before-a-lock) and [Saving before a quit](journal.md#saving-before-a-quit) explain. When the Mac goes to sleep, Sage locks at once, so the words since the last save are lost.

A stop with a message shows it in a toast. A refused microphone adds **Open System Settings**.

### The display stays awake

Display sleep locks Sage, so a long entry with no key or trackpad use would be cut off mid-sentence on a Mac whose display sleeps after a few minutes. While the mic is on, Sage asks macOS not to sleep the display from idleness.

The request is a power assertion named “Sage is dictating”, which `pmset -g assertions` lists. It starts when capture starts, not when you press the button, and it ends when the session ends, when Sage locks, and when Sage quits.

A closing lid, a real system sleep, and the screen saver are not stopped by it, so they still lock Sage and stop dictation. A mic left on keeps Sage unlocked, as [Dictation and the lock](security/lock.md#dictation-and-the-lock) explains. The code is `src/display_awake.zig`, which opens IOKit at run time, so the Sage executable does not link it.

## Audio is never saved

Sage captures sound only while a session runs. Sound is never written to a file, never logged, and never sent to the web view, which only receives text. Sage never logs transcript text either, and the core holds the text only long enough to pass it on.

Sage keeps these copies of the sound in memory, and zeroes each one:

- **The ring**: the core keeps about 60s in a ring, and zeroes it when the session ends. The worker also zeroes the small buffer it copies through.
- **The engine’s queue**: `libSageSpeech.dylib` copies each piece it is fed into a queue. It zeroes the piece once the analyzer has taken it, and zeroes whatever is left when the session ends.
- **The analyzer’s buffers**: the library keeps the last minute of the buffers it gave SpeechAnalyzer. It zeroes each one as it ages out, and the rest when the session ends. A temporary copy made for a format change is zeroed at once.

Two copies are out of Sage’s reach, so they are not zeroed: the Native SDK’s own capture buffers, and whatever SpeechAnalyzer and macOS keep inside themselves.

The engine runs on this Mac. `security-tests/dictation-no-audio.test.ts` checks these rules in the source:

- The web view has no `getUserMedia`, `MediaRecorder`, or `AudioContext`.
- The dictation source files write no files, log no text, and open no network connection.
- The app does not link the Speech framework.

## The microphone permission

The first time you dictate, macOS asks whether Sage may use the microphone. The prompt reads “Sage listens only while you dictate. Audio stays on this Mac and is never saved.”

Sage does not need the Speech Recognition permission, only the microphone. For a packaged app, `scripts/copy-agent-into-app.sh` writes the prompt’s text into `Info.plist` with PlistBuddy, before it signs the app.

`make dev` runs Sage as a plain program, not as an app. So macOS asks on behalf of the app that started it, such as Terminal, and Sage gets whatever mic access that app has. If that app’s access is off, dictation says so.

Turn that app on in Privacy & Security > Microphone, or run `make dev` from a terminal app that has access. `build.zig` still puts the text in the dev program (`microphone_usage_text`), because macOS stops a program that asks for the mic without one.

macOS remembers microphone access by how the app is signed. Release builds share one Developer ID, so access carries over from one update to the next.

An ad hoc build looks like a new app each time it changes, so macOS asks again after each ad hoc rebuild of Sage Local. Releases up to 0.6.4 were signed ad hoc too, so it asked again after each of those updates.

If you refuse, Sage says so and offers **Open System Settings**, which opens Privacy & Security > Microphone. The core fixes that address, and the web view never picks one. `src/microphone.zig` reads the permission with `AVCaptureDevice authorizationStatusForMediaType:`, because the Native SDK reports a refused permission, a missing mic, and a failed engine start as the same failure.

## The engine

Sage uses Apple’s on-device speech engine: SpeechAnalyzer with SpeechTranscriber, in its speech mode, asking for grey results and fast results. It is part of macOS 26 and later.

The Native SDK captures 16 kHz mono sound. SpeechAnalyzer asked for exactly that on the Macs tested, so the sound needs no conversion, and the library converts it if another Mac asks for a different format.

The engine needs an English speech model. macOS downloads it, keeps it up to date, and stores it outside Sage, so it is not in the Ollama models folder. Sage cannot delete it. Settings > Dictation shows a **Speech** section with a **Speech model** row:

- **Checking** until macOS has said what is installed. This lasts a moment after Sage starts. The core asks on a background thread, so the loop thread never waits for the speech service.
- **Installed**, or **Not downloaded** with a **Download** button
- **Downloading (40%)** while macOS fetches it
- **Download failed**, with **Try again** and the reason

If you press the mic without the model, Sage starts the download and shows its progress in a toast. When it finishes, the toast says to press ⌘D.

If macOS has not answered yet, the toast says “Sage is still checking the speech model. Try again in a moment.” Dictation is English only.

A Mac with no English speech model cannot dictate. The mic is hidden, and Settings > Dictation says “Dictation isn’t available in English on this Mac.”

### Why this engine

A voice test compared Apple’s engine with NVIDIA Parakeet. On everyday journaling the two came within one error in 758 words, and Parakeet did better only on names and numbers.

Parakeet was over Sage’s limits for speed and memory, and would have added a download of about 480 MB. [The dictation voice test](../scripts/dictation-spike/README.md#the-result) has the full results.

## Tidy

Tidy cleans up spoken text with the Tidy model, which you pick in Settings > Dictation. The default is `qwen3.5:9b`, the same as Dream’s.

Tidy fixes run-on sentences, adds paragraph breaks, and removes fillers, repeats, and false starts. It keeps your words, your first person, and your meaning.

Tidy never thinks, and Settings > Dictation lists only models that can answer without thinking. Sage sends `"think": false` to one that can turn thinking off, and no `think` field to one that never thinks. `SAGE_SUMMARY_MODEL` does not change Tidy’s model.

Nothing leaves this Mac, because the model runs in the local Ollama server.

Tidy shows in two places:

- **After Stop**: a **Tidy** button in the entry header cleans the stretch you dictated last. It stays until you type or leave the entry.
- **In the selection menu**: select text and choose **Tidy**. It is off, with a tooltip, when the selection holds anything but plain paragraphs, such as a heading, a list, or bold text. Spaces at the ends of a selection stay where they were, so the words around it are not joined.

The spinner reads “Tidying…”. The result replaces the text as paragraphs, in one undo step, and the header offers **Keep** and **Undo**. Undo restores the original text.

Typing, leaving, and Esc count as Keep. If you change the text while Tidy works, Sage drops the result and says so. That includes a change that moves no words, such as making a word bold or turning the paragraph into a heading.

These limits apply:

- **Plain paragraphs only**: Tidy swaps the text for new paragraphs, which would lose a heading, list, or mark.
- **16 KiB**: a longer request answers “Select less text to tidy.”
- **It waits behind Dream**: Ollama answers requests for one model in turn, so Tidy waits while Dream uses the same model. The wait counts toward a limit of 3 minutes, after which Tidy answers “Local AI did not answer in time.”
- **It refuses output that changes your words**: Sage compares the reply with the original. It must keep between 50% and 110% of the words, and at most 5% of its words can be new. Otherwise Tidy answers “Tidy would have changed your words, so Sage left them as they were.”

`journal.tidy` also answers with these messages:

- “Local AI is not running.” The toast says “Local AI isn’t running, so Sage can’t tidy.” and offers **Start local AI**.
- “The Tidy model is not downloaded. Download qwen3.5:9b in Settings › Models.”, when the default model is missing
- “The Tidy model lfm2.5:8b is not downloaded. Pick another in Settings › Dictation.”, when a model picked in Settings is missing
- “Could not tidy the text.”, when anything else goes wrong

A Tidy that finishes after Sage locks answers “Sage is locked.” and the text is dropped. The code is `tidy` in `src/ollama.zig` and `handleJournalTidy` in `src/main.zig`.

## Bridge commands

While Sage is locked, `journal.tidy` answers “Sage is locked.”, and the other commands below fail with `Locked`. `dictation.stop` is the exception, because it always answers.

- `dictation.status`: whether this Mac can dictate, the microphone and model state, and the running session. It answers at once, from what the engine has cached
- `dictation.start`: opens the mic and answers with the session number
- `dictation.stop`: stops a session, with `{ session, discard }`
- `dictation.openSettings`: opens Privacy & Security > Microphone
- `dictation.downloadModel`: starts the speech model download, and `dictation.status` reports its progress
- `journal.tidy`: cleans up the text it is given, and answers with the new text

`dictation.status` answers with this shape:

```ts
{
  available: boolean; // false hides the mic
  reason: "unsupported_os" | "engine_missing" | "no_english" | null;
  microphone: "granted" | "denied" | "restricted" | "undetermined";
  model: {
    state: "checking" | "installed" | "missing" | "downloading" | "failed";
    fraction: number | null; // 0 to 1 while downloading
    message: string | null; // why a download failed
  };
  session: number | null; // stays set until dictation:stopped
}
```

`dictation.start` refuses with an error name that the web view reads as the error code:

- `Locked` and `Securing`: Sage is locked, or still securing the journal
- `DictationUnavailable`: the Mac is older than macOS 26, the speech library is missing, or the Mac has no English speech model. It also covers a mic or a speech session that could not be opened. The web view then hides the mic.
- `SpeechModelChecking`: macOS has not said yet whether the model is installed, so try again in a moment
- `SpeechModelMissing`: the model is not installed yet
- `MicrophoneDenied`: you refused access, or an administrator restricted it
- `DictationBusy`: the last session is still ending

A session ends within about 0.1s of a stop, but the core refuses a new one until it has ended. The web view keeps the mic off until then.

`dictation.stop` with `discard: false` is Stop, ⌘D, and Esc. With `discard: true` it cancels at once and sends no more text, which is how leaving works. A session that does not exist is ignored.

## Window events

The core sends three events to the web view. Names stay under 64 bytes, and each payload stays under 8 KiB.

- `dictation:started` with `{ session }`: the mic is on, and the button switches from Starting to Listening. If you stop before this, it is not sent.
- `dictation:text` with `{ session, seq, final, volatile }`: `final` is the text that settled since the last event, and `volatile` is the whole grey tail now. It replaces the one before it. `seq` starts at 1 for each session and rises by 1, so a gap means an event was lost, and the web view says so.
- `dictation:stopped` with `{ session, reason, message }`: the reasons are in [What stops dictation](#what-stops-dictation). `message` has words only for `denied`, `no_input`, `input_lost`, and `engine_failed`.

A phrase moves from grey to final inside one event, so grey words never vanish before their text appears. A long final is cut into slices of up to 2 KiB at UTF-8 boundaries, and only the last slice carries the grey tail.

Control characters and invalid UTF-8 become spaces. The core sends no dictation events while Sage is locked, and it stops the session before the lock engages.

`dictation.start` answers before `dictation:started` or the first text arrives. The web view also asks `dictation.status` every 3 seconds while the mic is on and the window is visible. If two checks in a row show no session, it treats the session as ended with `engine_failed`.

## Threads

Audio passes through five steps, on four kinds of thread:

1. **Audio tap**: the Native SDK calls `captureSink` on its capture thread. The sink copies the samples into a ring of about 60s and sets a few flags. It takes no lock, allocates nothing, and never wakes the loop.
2. **Worker**: one thread per session drains the ring every 20 ms into the engine, up to 100 ms of sound at a time. On a normal stop it settles the engine. It ends the session itself in three cases:
   - No sound arrives for 2s.
   - The ring fills because the engine stopped taking sound.
   - A settle takes over 8s, which ends the session as `engine_failed`.

   The Apple engine never makes the worker wait, so it keeps its own count of sound it has not used yet. It reports a failure when that passes a minute.
3. **Result queue**: the engine reports text from its own threads. Each report goes into a queue under a short spin lock, and wakes the loop thread. A newer grey tail replaces one that is still queued.
4. **Loop thread**: `.effects_wake` drains the queue and builds the window events. A result from a session that is no longer current is dropped here. Only this thread starts and stops sessions, and nothing here touches SQLite.
5. **Window events**: `runtime.emitWindowEvent` sends them to the web view.

Tidy is a different path. It runs as a `tidy` job on the same queue as embeddings, in a worker thread that calls Ollama, as [Architecture](architecture.md#threads) explains.

## The speech library

SpeechAnalyzer is Swift only and starts at macOS 26, while Sage runs on macOS 11 and later. So the engine is a separate library, `libSageSpeech.dylib`, built from `src/speech/SageSpeech.swift`.

The Sage executable never links it. `src/speech_apple.zig` opens it at run time with `std.DynLib`, which is why the Speech framework and the Swift runtime do not appear in the executable’s load commands.

The library has a small C interface: `sage_speech_status`, `_install`, `_begin`, `_feed`, `_finish`, `_cancel`, and `_free`, plus an ABI version that Sage checks. Where Sage finds the library follows where its executable sits, as with the bundled Ollama:

- **A packaged app** loads `Contents/Frameworks/libSageSpeech.dylib` and ignores the environment variable below.
- **A [development build](architecture.md#the-launch-environment)** loads the absolute path in `SAGE_SPEECH_LIB_PATH`. `make dev` sets it to `zig-out/lib/libSageSpeech.dylib`, where the build installs the library.
- **Any other build**, such as the one `make build` makes, has no library.

If the file is missing, `dictation.status` answers `engine_missing`, and Settings says “Sage’s dictation files are missing. Reinstall Sage.”

If the file is there but the Mac is older than macOS 26, macOS refuses to load it. The answer is then `unsupported_os`, and Settings says “Dictation needs macOS 26 or later.” If the library loads but the Mac has no English speech model, the answer is `no_english`.

The loop thread never loads the library and never waits for macOS. A thread that starts with Sage loads it and asks for the model state, and the library keeps the answer in a cache that it refreshes in the background.

A status call reads the cache. Until the first answer, the model reads `checking`.

`build.zig` builds the library with `xcrun swiftc` for macOS 26 and installs it in `zig-out/lib/`. `make package` copies it into the app before signing.

Building it needs the macOS 26 SDK, which Xcode 26 includes. On a Mac without that SDK, `-Dspeech=false` skips it, and Sage then has no mic. [Developing Sage](development.md#what-you-need) has the command.

`native check` and `native test` do not build it. CI’s macOS job runs on `macos-26` and compiles the library on its own after the Zig tests, so a Swift error shows on the pull request. The release workflow runs on `macos-26` too, because packaging builds it.

After a macOS update, check that the engine still works.

A live test in `src/speech_apple.zig` feeds a recorded clip through the real engine and the whole core. It is skipped unless `SAGE_SPEECH_LIB_PATH` names a built library and `SAGE_SPEECH_TEST_WAV` names a 16 kHz mono 16-bit WAV file. It reads the first 20 seconds of the file, or as many as `SAGE_SPEECH_TEST_SECONDS` says.

macOS can add its own **Start Dictation…** item to the Edit menu. It is a separate feature of macOS, and Sage does not control it.
