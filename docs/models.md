# Models

This page explains which Ollama models Sage uses and where you pick them. It also covers how Settings > Models recommends, downloads, and deletes them, and what happens when the Ollama server is not running.

The section is `frontend/src/components/settings-models.tsx`, and the Ollama client is `src/ollama.zig`.

## Which models Sage uses

Sage uses four kinds of model, all served by Ollama on this Mac:

- **Chat model**: the model you pick in Chat. A new chat starts with the default in Settings > Agent. With none saved, it uses `qwen3.5:9b` if it is pulled, then the first listed chat model.
- **Summary model**: the model Dream uses for summaries, titles, and memories. You pick it in Settings > Dream. The default is `qwen3.5:9b`, and `SAGE_SUMMARY_MODEL` wins over the choice.
- **Tidy model**: the model Tidy uses to clean up dictated text. You pick it in Settings > Dictation. The default is `qwen3.5:9b`.
- **Embedding model**: the model that turns text into vectors for search. You pick its family in Settings > Dream.
  - The default is `nomic-embed-text`, and another choice is `embeddinggemma`. Any pulled tag of either one counts.
  - The third choice is `qwen3-embedding:0.6b`, and only that size counts.
  - `SAGE_EMBED_MODEL` wins over the choice and changes the name Sage looks for. A model that Settings > Dream doesn’t list gets no task prefixes, as [Dream](dream.md#embedding-prefixes) explains.

Sage skips any model Ollama marks as cloud-hosted, and the Chat agent refuses one even if a request names it. The Chat picker also leaves out the embedding models Settings > Dream lists, and the one Sage uses.

## Picking models

Settings has a place for each kind of model:

- **Settings > Agent**: **Model**, **Thinking**, and **Context length** for new chats. A change in a chat changes only that chat, as [Chat](agent/frontend.md#the-model-picker) explains.
- **Settings > Dream**: **Summary model** and **Embedding model**. Switching the embedding model builds the search index again, as [Dream](dream.md#switching-the-embedding-model) explains.
- **Settings > Dictation**: **Tidy model**, and the speech model

The summary and Tidy lists come from `ollama.modelInfo`, which asks Ollama’s `/api/show` what each pulled model can do:

- **The summary list** holds the models that write text.
- **The Tidy list** holds the ones that can also answer without thinking, because Tidy never thinks.

A choice that is no longer downloaded shows “(not downloaded)” after its name.

Each choice is a row in `app_setting`, which `src/model_settings.zig` reads and writes, so it survives Delete all data. When `SAGE_SUMMARY_MODEL` or `SAGE_EMBED_MODEL` is set, its row can’t be changed and says which variable sets it.

A saved summary, Tidy, or chat model must match a pulled name exactly. The built-in summary and Tidy defaults match any tag that starts with them, such as `qwen3.5:9b-mlx`.

A job reads the choice when it starts, so a change reaches the next summary, embedding, or Tidy.

Sage also skips the `llamacpp:` entries that Ollama’s llama.cpp runner lists beside a model. You did not pull them. If Ollama lists a name twice, Sage shows it once.

Dictation needs one more model, which is not an Ollama model. macOS provides the speech model, as [Dictation](dictation.md#the-engine) explains.

## Settings > Models

Settings > Models has two parts:

- **Installed**: the chat models Ollama has pulled, each with a Delete button
- **Recommended**: text models that should run well on this Mac, each with a Download button

The page reads the chip name and memory size through `system.hardware`, and its subtitle names them.

## How recommendations work

Recommendations come from canirun.ai grades saved in `frontend/src/lib/canirun-catalog.json`. Sage never contacts canirun.ai while it runs. Clicking a model name opens that model’s canirun.ai page in your browser.

A model appears under Recommended when it meets all of these:

- It has an Ollama tag and is a chat, code, or reasoning model.
- It has at least 6 billion parameters.
- Its grade for the closest matching Mac chip and memory size says it fits, with a score of at least 50.

The list is sorted by score, then by size, and capped at 25 models. To refresh the saved grades, run `npm --prefix frontend run catalog` and commit the new JSON.

## Model names

Settings > Models and the Chat model picker show each model by a name from Sage’s own list, such as Qwen 3.5 9B for `qwen3.5:9b`. The list names every model family on ollama.com that you can download, and leaves out models that run only in Ollama’s cloud. It started from the canirun.ai names and ollama.com, and you update it by hand in `frontend/src/lib/model-names.ts`.

A tag reads as its family’s name, then the rest of its parts, so `qwen3.5:9b-mlx` reads Qwen 3.5 9B MLX. A few tags need more than that, such as DeepSeek R1 Distill 14B for `deepseek-r1:14b`, and the list names them whole. A tag whose family isn’t on the list shows as it is.

Hovering a model’s name shows its tag.

## Downloading and deleting

- **Download**: `ollama.pull` starts a download. Only one download runs at a time, so the other Download buttons are off until it ends.
- **Progress**: the table shows progress from `ollama.pulls`, and Cancel calls `ollama.pullCancel`.
- **Delete**: `ollama.delete` removes the model from this Mac.
  - The models folder is shared, so other apps that use it lose the model too. The dialog says so.
  - When Sage uses the model, the dialog names what for, such as “Sage uses this model for Dream and Tidy.”

The Installed table reloads when a download finishes.

`ModelDownloadsProvider` owns the polling and the one-at-a-time rule for Settings > Models and for [First-launch setup](onboarding.md#the-downloads-screen). Setup queues the models it needs in the `onboarding.downloads` row. The provider keeps downloading them after setup ends, after a restart, and after an unlock, until each model is ready or you cancel it.

A download keeps running while Sage is locked. After an unlock or a refresh, the provider reads it back, so Settings > Models shows its progress again.

## When Ollama is not running

Chat and Settings > Models show a notice that says “Local AI isn’t running”, with a “Start local AI” button. Settings > Models also says to start local AI before you download or delete models. Clicking Dream in the sidebar opens a dialog with the same button, as [Dream](dream.md#when-dream-cannot-run) explains.

Start local AI calls `ollama.start`:

1. The core starts the bundled server, unless it is already running.
2. It answers once `/api/tags` replies. If that takes longer than 30s, the start fails.

While the call runs, the notice reads “Starting local AI…” and the button reads “Starting…”. If the start fails, the notice shows the reason and the button comes back. The reasons are:

- **“Sage’s local AI files are missing. Reinstall Sage.”**: the app has no bundled copy of Ollama. In a [development build](architecture.md#the-launch-environment), `SAGE_OLLAMA_PATH` names no binary.
- **“Port 11435 is in use by another app.”**: in Sage Local the port is 11437, and outside an app bundle, such as `make dev`, it is 11436.
- **“Local AI did not start in time.”**: the server ran but did not answer within 30s.
- **“Could not start local AI.”**: any other failure.

The port and “did not start in time” messages end with the server’s last log line, when there is one.

`OllamaProvider` (`frontend/src/components/ollama-provider.tsx`) checks `embeddings.status` every 4s to see whether Ollama is running, then lists models with `ollama.models` when it is. While Sage is unlocked, the same check also restarts a server that has crashed, at most once every 10s. Chat, Dream, and Settings > Models all read this one check.

A check that is still waiting on Ollama holds back the next one. A hidden window skips the check and runs it once when it comes back. When Ollama comes up, Chat reloads its model list and Settings > Models reloads its Installed table.

## Bridge commands

While Sage is locked, every command below fails. `ollama.models`, `ollama.modelInfo`, `ollama.delete`, `ollama.start`, and `ollama.setupStatus` answer “Sage is locked.”, and the rest fail with `Locked`.

- `ollama.models`: pulled chat models, each name once, without the embedding models, cloud models, or `llamacpp:` runner entries
- `ollama.modelInfo`: what each pulled model can do, from `/api/show`. It answers `{ running, models }`, and each model is `{ name, completion, embedding, thinking, skipsThinking }`. `skipsThinking` says the model can answer without thinking.
- `settings.models`: what each picker shows. It answers `{ chat, summaryModel, embedModel, tidyModel, embedModels, defaults }`:
  - `chat` is `{ model, thinking, contextLength }`, the defaults for a new chat. One left unset is null.
  - `summaryModel`, `embedModel`, and `tidyModel` are each `{ name, source }`, where `source` is `default`, `saved`, or `env`.
  - `embedModels` lists the embedding models Settings > Dream offers, each as `{ family, tag }`.
  - `defaults` holds the built-in names, as `{ summaryModel, embedModel, tidyModel }`.
- `settings.saveModels`: saves `chatModel`, `chatThinking`, `chatContextLength`, `summaryModel`, or `tidyModel`, and answers like `settings.models`. Null goes back to the default. A context length must be from 4096 to 262144.
- `ollama.pull`, `ollama.pulls`, and `ollama.pullCancel`: start a download, report its progress, and cancel it
- `ollama.delete`: removes one model
- `ollama.start`: starts the bundled server and answers once it replies
- `ollama.setupStatus`: whether the bundled Ollama is in the app and the server is running, and the embedding and summary model names, for [First-launch setup](onboarding.md#step-1-local-ai)
- `system.hardware`: the chip name, memory size, and CPU core count
