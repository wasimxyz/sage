import {
  type ChatModelPrefs,
  DEFAULT_CHAT_MODEL,
  DEFAULT_CONTEXT_LENGTH,
  normalizeContextLength,
} from "./chat/model-prefs.ts";
import { rawHandlerError } from "./handler-errors.ts";

/** Where a model choice came from. `env` is a `SAGE_*_MODEL` variable. */
export type ModelSource = "default" | "env" | "saved";

export interface ModelChoice {
  name: string;
  source: ModelSource;
}

/**
 * An embedding model Settings › Dream offers. A tag that names a size, like
 * `qwen3-embedding:0.6b`, holds the entry to that size.
 */
export interface EmbedModelEntry {
  family: string;
  tag: string;
}

/** What `settings.models` answers. */
export interface ModelSettings {
  /** What a new chat starts with. Null means Sage picks. */
  chat: {
    contextLength: number | null;
    model: string | null;
    thinking: boolean | null;
  };
  defaults: { embedModel: string; summaryModel: string; tidyModel: string };
  embedModel: ModelChoice;
  /** The embedding models Settings › Dream offers, by family and pull tag. */
  embedModels: EmbedModelEntry[];
  summaryModel: ModelChoice;
  tidyModel: ModelChoice;
}

/** The fields `settings.saveModels` takes. Null goes back to the default. */
export interface ModelSettingsPatch {
  chatContextLength?: number | null;
  chatModel?: string | null;
  chatThinking?: boolean | null;
  summaryModel?: string | null;
  tidyModel?: string | null;
}

/** One pulled model, from `ollama.modelInfo`. */
export interface ModelInfo {
  completion: boolean;
  embedding: boolean;
  name: string;
  /** The model can answer without thinking, which Tidy needs. */
  skipsThinking: boolean;
  thinking: boolean;
}

/**
 * What a new chat starts with: the Settings › Agent defaults, and Sage's own
 * pick for any left unset. An empty model means Sage picks one once local AI
 * lists its models.
 */
export function chatDefaults(settings: ModelSettings | null): ChatModelPrefs {
  const chat = settings?.chat;
  return {
    contextLength:
      chat?.contextLength === null || chat?.contextLength === undefined
        ? DEFAULT_CONTEXT_LENGTH
        : normalizeContextLength(chat.contextLength),
    model: chat?.model ?? "",
    thinking: chat?.thinking ?? true,
  };
}

/**
 * The model a new chat uses when no default is saved: Sage's built-in one if
 * it is downloaded, else the first chat model.
 */
export function fallbackChatModel(names: readonly string[]): string {
  return names.includes(DEFAULT_CHAT_MODEL)
    ? DEFAULT_CHAT_MODEL
    : (names[0] ?? "");
}

/** Whether no Chat default is saved yet. */
export function hasNoChatDefaults(settings: ModelSettings): boolean {
  const { chat } = settings;
  return (
    chat.model === null && chat.thinking === null && chat.contextLength === null
  );
}

/**
 * The one-time move of Chat's last pick, which older versions kept in local
 * storage, into the Settings › Agent defaults. Nothing is saved when Settings
 * already has a default, or when there was no pick.
 */
export function legacyChatDefaults(
  settings: ModelSettings,
  legacy: ChatModelPrefs | null
): ModelSettingsPatch | null {
  if (legacy === null || !hasNoChatDefaults(settings)) {
    return null;
  }
  return {
    chatContextLength: legacy.contextLength,
    chatModel: legacy.model.length > 0 ? legacy.model : null,
    chatThinking: legacy.thinking,
  };
}

/** Models that can write a summary. Embedding models can't. */
export function summaryModelNames(models: readonly ModelInfo[]): string[] {
  return models
    .filter((model) => model.completion && !model.embedding)
    .map((model) => model.name);
}

/** Models that can tidy text: they write, and they can skip thinking. */
export function tidyModelNames(models: readonly ModelInfo[]): string[] {
  return models
    .filter(
      (model) => model.completion && !model.embedding && model.skipsThinking
    )
    .map((model) => model.name);
}

/** The family of a pulled tag, as the core reads it: no host, no tag. */
export function modelFamily(name: string): string {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const colon = base.indexOf(":");
  return colon === -1 ? base : base.slice(0, colon);
}

/** The tag of a pulled name, such as `v1.5`, or null when it has none. */
function modelTag(name: string): string | null {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const colon = base.indexOf(":");
  return colon === -1 ? null : base.slice(colon + 1);
}

/**
 * Whether pulled model `name` is `entry`'s model, as the core reads it. An
 * entry whose tag names a size takes only that size, since
 * `qwen3-embedding:latest` is the 8B model. Other entries take any tag.
 */
export function isEmbedEntryModel(
  entry: EmbedModelEntry,
  name: string
): boolean {
  if (modelFamily(name) !== entry.family) {
    return false;
  }
  const size = modelTag(entry.tag);
  return size === null || (modelTag(name) ?? "latest") === size;
}

/** The pulled model of `entry`, if any. */
export function pulledModelOf(
  entry: EmbedModelEntry,
  names: readonly string[]
): string | null {
  return names.find((name) => isEmbedEntryModel(entry, name)) ?? null;
}

/**
 * Whether `choice` names a model that is not downloaded. A saved choice must
 * match a pulled name exactly, and the built-in one only its start, as the
 * core matches them.
 */
export function choiceMissing(
  choice: ModelChoice,
  names: readonly string[]
): boolean {
  if (choice.source === "saved") {
    return !names.includes(choice.name);
  }
  return !names.some((name) => name.startsWith(choice.name));
}

/** Whether pulled model `name` is the one `choice` resolves to. */
export function choiceMatches(choice: ModelChoice, name: string): boolean {
  if (choice.source === "saved") {
    return name === choice.name;
  }
  return name.startsWith(choice.name);
}

/**
 * Whether pulled model `name` is the embedding model `choice` names. A choice
 * from Settings names a family in `entries`.
 */
export function embedChoiceMatches(
  choice: ModelChoice,
  name: string,
  entries: readonly EmbedModelEntry[]
): boolean {
  if (choice.source === "env") {
    return name.startsWith(choice.name);
  }
  const entry = entries.find(({ family }) => family === choice.name);
  return entry
    ? isEmbedEntryModel(entry, name)
    : modelFamily(name) === choice.name;
}

/** What Sage uses pulled model `name` for, as a list for a sentence. */
export function modelUses(name: string, settings: ModelSettings): string[] {
  const uses: string[] = [];
  if (choiceMatches(settings.summaryModel, name)) {
    uses.push("Dream");
  }
  if (embedChoiceMatches(settings.embedModel, name, settings.embedModels)) {
    uses.push("search");
  }
  if (choiceMatches(settings.tidyModel, name)) {
    uses.push("Tidy");
  }
  if (settings.chat.model === name) {
    uses.push("new chats");
  }
  return uses;
}

/** "a", "a and b", or "a, b, and c". */
export function joinUses(uses: readonly string[]): string {
  if (uses.length <= 2) {
    return uses.join(" and ");
  }
  return `${uses.slice(0, -1).join(", ")}, and ${uses.at(-1)}`;
}

/**
 * What to say when a model setting could not be saved. The core refuses with
 * an error name, and an unknown one gets `fallback`.
 */
export function modelSettingsError(error: unknown, fallback: string): string {
  const raw = rawHandlerError(error);
  if (raw.includes("Locked")) {
    return "Unlock the app first.";
  }
  if (raw.includes("Securing")) {
    return "Wait until Sage finishes securing your journal.";
  }
  if (raw.includes("EmbedModelFromEnv")) {
    return "SAGE_EMBED_MODEL sets this model.";
  }
  return fallback;
}
