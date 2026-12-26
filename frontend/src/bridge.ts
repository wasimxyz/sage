import type {
  ChatRelayBridge,
  ChatRelayRequest,
  ChatRelayResponse,
} from "./lib/chat/chat-relay.ts";
import {
  type DictationStopReason,
  dictationStopReasons,
} from "./lib/dictation-session.ts";
import type { ExportCounts } from "./lib/export-data-flow";
import { handlerErrorMessage } from "./lib/handler-errors.ts";
import { memoryEnabledFrom } from "./lib/memory-feature.ts";
import type {
  ModelChoice,
  ModelInfo,
  ModelSettings,
  ModelSettingsPatch,
} from "./lib/model-settings.ts";
import {
  collectPendingEmbeddings,
  type PendingCursor,
  type PendingEmbeddings,
  type PendingPage,
} from "./lib/pending-embeddings.ts";
import type { NativeSdkInvokeError, NativeSdkJson } from "./zero";

// Command names and allowed origins are declared in app.json and again in src/main.zig.

export type BodyFormat = "plain" | "tiptap" | "markdown";

export interface BuildFeatures {
  memory: boolean;
}

export interface JournalEntryMeta {
  date: string;
  format: BodyFormat;
  id: number;
  title: string;
  updatedAt: string;
  wordCount: number;
}

export interface JournalEntry extends JournalEntryMeta {
  body: string;
}

export interface JournalSearchResult extends JournalEntryMeta {
  excerpt: string;
}

export type ChatSearchRole = "assistant" | "user";

export interface ChatSearchHit {
  conversationId: number;
  excerpt: string;
  role: ChatSearchRole | null;
  seq: number | null;
  title: string;
  updatedAt: string;
}

export interface ImportFile {
  body: string;
  created: string;
  modified: string;
  name: string;
}

// Save chunks must fit the native payload decoder (128 KiB per call) after
// JSON escaping; 32 KiB keeps saves to a handful of round trips for long
// chat transcripts instead of hundreds.
const chunkBytes = 32 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const whitespacePattern = /\s+/u;

function nativeBridge() {
  const { zero } = window;
  if (!zero) {
    throw new Error("The native journal bridge is not available.");
  }
  return zero;
}

function asRecord(value: NativeSdkJson): { [key: string]: NativeSdkJson } {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Unexpected bridge response.");
  }
  return value;
}

function asString(value: NativeSdkJson | undefined): string {
  if (typeof value !== "string") {
    throw new Error("Unexpected bridge response.");
  }
  return value;
}

function asNumber(value: NativeSdkJson | undefined): number {
  if (typeof value !== "number") {
    throw new Error("Unexpected bridge response.");
  }
  return value;
}

function asBoolean(value: NativeSdkJson | undefined): boolean {
  if (typeof value !== "boolean") {
    throw new Error("Unexpected bridge response.");
  }
  return value;
}

function asBooleanOrNull(value: NativeSdkJson | undefined): boolean | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asBoolean(value);
}

function asStringOrNull(value: NativeSdkJson | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asString(value);
}

function asNumberOrNull(value: NativeSdkJson | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asNumber(value);
}

function asChatSearchRole(
  value: NativeSdkJson | undefined
): ChatSearchRole | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value === "assistant" || value === "user") {
    return value;
  }
  throw new Error("Unexpected bridge response.");
}

function formatOf(value: NativeSdkJson | undefined): BodyFormat {
  if (value === "tiptap" || value === "markdown") {
    return value;
  }
  return "plain";
}

function invokeErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = String((error as NativeSdkInvokeError).code);
    const message =
      error instanceof Error ? error.message : "Bridge command failed.";
    return `${code}: ${message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Bridge command failed.";
}

const missingRowCode = "NotFound";

function errorCode(error: unknown): string | null {
  if (error && typeof error === "object" && "code" in error) {
    const { code } = error as { code: unknown };
    if (typeof code === "string" && code.length > 0) {
      return code;
    }
  }
  return null;
}

/** True when the core failed with the error named `code`. */
export function hasErrorCode(error: unknown, code: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4; depth += 1) {
    if (current === null || current === undefined) {
      break;
    }
    if (errorCode(current) === code) {
      return true;
    }
    if (current instanceof Error) {
      if (
        current.message === code ||
        current.message.startsWith(`${code}:`) ||
        current.message.endsWith(`: ${code}`)
      ) {
        return true;
      }
      current = current.cause;
      continue;
    }
    break;
  }
  return false;
}

export function isMissingRowError(error: unknown): boolean {
  return hasErrorCode(error, missingRowCode);
}

async function invoke(
  command: string,
  payload: { [key: string]: NativeSdkJson } = {}
): Promise<NativeSdkJson> {
  try {
    return await nativeBridge().invoke(command, payload);
  } catch (error) {
    throw new Error(invokeErrorMessage(error), { cause: error });
  }
}

function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

function sliceUtf8Bytes(
  bytes: Uint8Array,
  byteOffset: number,
  maxBytes: number
): { byteLength: number; text: string } {
  if (byteOffset >= bytes.byteLength) {
    return { byteLength: 0, text: "" };
  }
  let end = Math.min(byteOffset + maxBytes, bytes.byteLength);
  if (end < bytes.byteLength) {
    // biome-ignore lint/suspicious/noBitwiseOperators: masks UTF-8 continuation bytes (0x80) to avoid splitting a multibyte sequence
    while (end > byteOffset && (bytes[end] & 0xc0) === 0x80) {
      end -= 1;
    }
  }
  return {
    byteLength: end - byteOffset,
    text: decoder.decode(bytes.subarray(byteOffset, end)),
  };
}

function metaFrom(row: { [key: string]: NativeSdkJson }): JournalEntryMeta {
  return {
    date: asString(row.date),
    format: formatOf(row.format),
    id: asNumber(row.id),
    title: asString(row.title),
    updatedAt: asStringOrNull(row.updatedAt) ?? "",
    wordCount: asNumber(row.wordCount),
  };
}

export function hasNativeBridge(): boolean {
  return window.zero !== undefined;
}

export async function waitForNativeBridge(timeoutMs = 4000): Promise<boolean> {
  if (hasNativeBridge()) {
    return true;
  }
  const started = Date.now();
  return await new Promise((resolve) => {
    const timer = window.setInterval(() => {
      if (hasNativeBridge()) {
        window.clearInterval(timer);
        resolve(true);
        return;
      }
      if (Date.now() - started >= timeoutMs) {
        window.clearInterval(timer);
        resolve(false);
      }
    }, 50);
  });
}

export function startWindowDrag(): void {
  const { zero } = window;
  if (!zero) {
    return;
  }
  zero.invoke("window.drag").catch(() => {
    // Window dragging is best-effort; failures are not actionable.
  });
}

export async function alignTitlebarButtons(
  heightPx: number,
  leadingPx?: number
): Promise<boolean> {
  const { zero } = window;
  if (!zero) {
    return false;
  }
  const payload: { [key: string]: NativeSdkJson } = { height: heightPx };
  if (leadingPx !== undefined) {
    payload.leading = leadingPx;
  }
  try {
    const result = await zero.invoke("window.alignTitlebar", payload);
    return (
      result !== null &&
      typeof result === "object" &&
      !Array.isArray(result) &&
      result.fullscreen === true
    );
  } catch {
    // Titlebar alignment is best-effort; failures are not actionable.
    return false;
  }
}

export async function listEntries(): Promise<JournalEntryMeta[]> {
  const response = asRecord(await invoke("journal.list", {}));
  const { entries } = response;
  if (!Array.isArray(entries)) {
    throw new Error("Unexpected bridge response.");
  }
  return entries.map((item) => metaFrom(asRecord(item)));
}

export async function getBuildFeatures(): Promise<BuildFeatures> {
  const response = asRecord(await invoke("features.get", {}));
  return { memory: memoryEnabledFrom(response) };
}

export async function searchEntries(
  query: string
): Promise<JournalSearchResult[]> {
  const response = asRecord(await invoke("journal.search", { query }));
  const { entries } = response;
  if (!Array.isArray(entries)) {
    throw new Error("Unexpected bridge response.");
  }
  return entries.map((item) => {
    const row = asRecord(item);
    return { ...metaFrom(row), excerpt: asString(row.excerpt) };
  });
}

export async function searchConversations(
  query: string
): Promise<ChatSearchHit[]> {
  const response = asRecord(await invoke("chat.search", { query }));
  const { hits } = response;
  if (!Array.isArray(hits)) {
    throw new Error("Unexpected bridge response.");
  }
  return hits.map((item) => {
    const row = asRecord(item);
    return {
      conversationId: asNumber(row.conversationId),
      excerpt: asString(row.excerpt),
      role: asChatSearchRole(row.role),
      seq: asNumberOrNull(row.seq),
      title: asString(row.title),
      updatedAt: asString(row.updatedAt),
    };
  });
}

export async function searchMemories(
  query: string
): Promise<MemorySearchHit[]> {
  const response = asRecord(await invoke("memory.search", { query }));
  const { hits } = response;
  if (!Array.isArray(hits)) {
    throw new Error("Unexpected bridge response.");
  }
  return hits.map((item) => memorySearchHitFrom(item));
}

export async function getEntry(id: number): Promise<JournalEntry> {
  let offset = 0;
  let body = "";
  let meta: JournalEntryMeta | null = null;
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: chunked reads are sequential — each chunk's offset depends on the prior chunk's byte length
    const response = asRecord(await invoke("journal.get", { id, offset }));
    if (!meta) {
      meta = metaFrom(response);
    }
    const chunk = asString(response.chunk);
    body += chunk;
    if (asBoolean(response.done)) {
      break;
    }
    offset += utf8ByteLength(chunk);
  }
  return { ...meta, body };
}

export async function saveEntry(input: {
  id: number | null;
  title: string;
  date: string;
  wordCount: number;
  format: BodyFormat;
  body: string;
}): Promise<{ id: number; updatedAt: string }> {
  let offset = 0;
  let savedId = input.id;
  const bodyBytes = encoder.encode(input.body);
  const totalBytes = bodyBytes.byteLength;
  for (;;) {
    const chunk = sliceUtf8Bytes(bodyBytes, offset, chunkBytes);
    const done = offset + chunk.byteLength >= totalBytes;
    // biome-ignore lint/performance/noAwaitInLoops: chunked writes are sequential — each chunk's offset depends on the prior chunk's bytes written
    const result = await invoke("journal.save", {
      chunk: chunk.text,
      date: input.date,
      done,
      format: input.format,
      id: savedId,
      offset,
      title: input.title,
      wordCount: input.wordCount,
    });
    const response = asRecord(result);
    if (response.id !== null) {
      savedId = asNumber(response.id);
    }
    if (done) {
      if (savedId === null) {
        throw new Error("Save did not return an entry id.");
      }
      return {
        id: savedId,
        updatedAt: asStringOrNull(response.updatedAt) ?? "",
      };
    }
    offset += chunk.byteLength;
  }
}

export async function deleteEntry(id: number): Promise<void> {
  await invoke("journal.delete", { id });
}

export async function openMarkdownFileDialog(): Promise<string[]> {
  // The core retains this picker result and limits journal.readFile to it.
  const result = await invoke("journal.importDialog", {});
  if (result === null) {
    return [];
  }
  if (!Array.isArray(result)) {
    throw new Error("Unexpected bridge response.");
  }
  return result.map((item) => asString(item));
}

export async function openExportDirectoryDialog(): Promise<string | null> {
  // The native side runs the picker and remembers the folder. journal.export
  // accepts that folder and no other, so the picker decision cannot be
  // replaced by a path from this process.
  const response = asRecord(await invoke("journal.exportDialog", {}));
  return asStringOrNull(response.path);
}

export async function exportData(destDir: string): Promise<ExportCounts> {
  const response = asRecord(await invoke("journal.export", { destDir }));
  return {
    conversations: asNumber(response.conversations),
    entries: asNumber(response.entries),
  };
}

export interface DataCounts {
  conversations: number;
  embeddings: number;
  entries: number;
  memories: number;
}

export async function getDataCounts(): Promise<DataCounts> {
  const response = asRecord(await invoke("data.counts", {}));
  return {
    conversations: asNumber(response.conversations),
    embeddings: asNumber(response.embeddings),
    entries: asNumber(response.entries),
    memories: asNumber(response.memories),
  };
}

export async function deleteJournalEntries(): Promise<void> {
  await invoke("data.deleteEntries", {});
}

export async function deleteConversations(): Promise<void> {
  await invoke("data.deleteConversations", {});
}

export async function deleteEmbeddings(): Promise<void> {
  await invoke("data.deleteEmbeddings", {});
}

export async function deleteMemories(): Promise<void> {
  await invoke("data.deleteMemories", {});
}

export async function deleteAllData(): Promise<void> {
  await invoke("data.deleteAll", {});
}

export async function readImportFile(path: string): Promise<ImportFile> {
  let offset = 0;
  let body = "";
  let created = "";
  let modified = "";
  let name = "";
  for (;;) {
    const response = asRecord(
      // biome-ignore lint/performance/noAwaitInLoops: chunked reads are sequential — each chunk's offset depends on the prior chunk's byte length
      await invoke("journal.readFile", { offset, path })
    );
    if (name.length === 0) {
      created = asString(response.created);
      modified = asString(response.modified);
      name = asString(response.name);
    }
    const chunk = asString(response.chunk);
    body += chunk;
    if (asBoolean(response.done)) {
      break;
    }
    offset += utf8ByteLength(chunk);
  }
  return { body, created, modified, name };
}

export interface OllamaStatus {
  modelPulled: boolean;
  running: boolean;
}

export async function getOllamaStatus(): Promise<OllamaStatus> {
  const response = asRecord(await invoke("embeddings.status", {}));
  return {
    modelPulled: asBoolean(response.modelPulled),
    running: asBoolean(response.running),
  };
}

export interface EmbeddingResult {
  chunks: number;
  dimensions: number;
  model: string;
}

export async function generateEmbeddings(id: number): Promise<EmbeddingResult> {
  const response = asRecord(await invoke("embeddings.generate", { id }));
  return {
    chunks: asNumber(response.chunks),
    dimensions: asNumber(response.dimensions),
    model: asString(response.model),
  };
}

/** Indexes up to one batch of a chat's new messages for Chat's chat search. */
export async function generateChatEmbeddings(
  chatId: number
): Promise<{ more: boolean }> {
  const response = asRecord(await invoke("embeddings.generate", { chatId }));
  return { more: asBoolean(response.more) };
}

export type { PendingEmbeddings } from "./lib/pending-embeddings.ts";

/** Embeds the summary Sage stores for an entry again, with no summary model. */
export async function generateSummaryEmbedding(
  entryId: number
): Promise<{ updated: boolean }> {
  const response = asRecord(
    await invoke("embeddings.generate", { summaryId: entryId })
  );
  return { updated: asBoolean(response.updated) };
}

/**
 * Embeds one of Dream's lines again from its wording, after the embedding
 * model changed.
 */
export async function generateLineEmbedding(
  lineId: number
): Promise<{ updated: boolean }> {
  const response = asRecord(await invoke("embeddings.generate", { lineId }));
  return { updated: asBoolean(response.updated) };
}

function asNumberList(value: unknown): number[] {
  return Array.isArray(value) ? value.map((item) => asNumber(item)) : [];
}

async function readPendingPage(after: PendingCursor): Promise<PendingPage> {
  const response = asRecord(
    await invoke("embeddings.pending", {
      entryAfter: after.entryAfter,
      lineAfter: after.lineAfter,
      summaryAfter: after.summaryAfter,
    })
  );
  const { chatIds, ids, lineIds, summaryIds } = response;
  if (!Array.isArray(ids)) {
    throw new Error("Unexpected bridge response.");
  }
  return {
    chatIds: asNumberList(chatIds),
    entryIds: ids.map((item) => asNumber(item)),
    lineIds: asNumberList(lineIds),
    moreEntries: asBoolean(response.moreEntries),
    moreLines: asBoolean(response.moreLines),
    moreSummaries: asBoolean(response.moreSummaries),
    summaryIds: asNumberList(summaryIds),
  };
}

/**
 * Everything that needs embedding: entries, chats, entry summaries whose
 * vector is from an older recipe or another model, and Dream's lines with no
 * vector. Sage answers in pages, which this reads through.
 */
export function listPendingEmbeddings(): Promise<PendingEmbeddings> {
  return collectPendingEmbeddings(readPendingPage);
}

export interface DreamStatus {
  done: number;
  lastDreamedAt: string | null;
  pending: number;
  running: boolean;
  total: number;
}

export interface DreamStartResult {
  ok: boolean;
  total: number;
}

export async function startDream(): Promise<DreamStartResult> {
  const response = asRecord(await invoke("dream.start", {}));
  return {
    ok: asBoolean(response.ok),
    total: asNumber(response.total),
  };
}

/** Stops a running Dream. False when none was going. */
export async function stopDream(): Promise<boolean> {
  const response = asRecord(await invoke("dream.stop", {}));
  return asBoolean(response.stopped);
}

export async function getDreamStatus(): Promise<DreamStatus> {
  const response = asRecord(await invoke("dream.status", {}));
  return {
    done: asNumber(response.done),
    lastDreamedAt: asStringOrNull(response.lastDreamedAt),
    pending: asNumber(response.pending),
    running: asBoolean(response.running),
    total: asNumber(response.total),
  };
}

export function onDreamStarted(
  callback: (payload: { total: number }) => void
): () => void {
  return onWindowEvent("dream:started", (detail) => {
    try {
      const record = asRecord(detail);
      callback({ total: asNumber(record.total) });
    } catch {
      // Ignore a malformed window event.
    }
  });
}

export function onDreamProgress(
  callback: (payload: { done: number; total: number }) => void
): () => void {
  return onWindowEvent("dream:progress", (detail) => {
    try {
      const record = asRecord(detail);
      callback({
        done: asNumber(record.done),
        total: asNumber(record.total),
      });
    } catch {
      // Ignore a malformed window event.
    }
  });
}

export function onDreamFinished(
  callback: (payload: {
    failures: number;
    lines: number;
    topics: number;
  }) => void
): () => void {
  return onWindowEvent("dream:finished", (detail) => {
    try {
      const record = asRecord(detail);
      callback({
        failures: asNumber(record.failures),
        lines: asNumber(record.lines),
        topics: asNumber(record.topics),
      });
    } catch {
      // Ignore a malformed window event.
    }
  });
}

/** What `memory.search` matched a topic by, best first. */
export type MemorySearchMatch = "line" | "name" | "note" | "otherName";

/** One topic the search dialog found. Topic 0 is About you. */
export interface MemorySearchHit {
  /** The match's words: the name, the other name, or the words around it. */
  excerpt: string;
  /** The day a source last named the topic, or null when none has. */
  lastMentionedOn: string | null;
  matched: MemorySearchMatch;
  name: string;
  topicId: number;
}

// --- topics ---

export type TopicKind = "person" | "pet" | "place" | "project";
export type TopicOrigin = "dream" | "user";

/** One row of the Topics list. Hidden topics are in it, flagged. */
export interface TopicSummary {
  /** The newest line's text, or null when the topic has none. */
  firstLine: string | null;
  /** A topic has a page when it is not hidden and is pinned or has 3 sources. */
  hasPage: boolean;
  hidden: boolean;
  id: number;
  kind: TopicKind;
  lastMentionedOn: string | null;
  name: string;
  origin: TopicOrigin;
  otherNames: string[];
  pinned: boolean;
  sourceCount: number;
}

export interface TopicList {
  topics: TopicSummary[];
  /** True when the list stopped short because the answer would not fit. */
  truncated: boolean;
}

export interface TopicLineSource {
  id: number;
  /** The local day the source wrote it, `YYYY-MM-DD`. */
  saidOn: string;
  /** The entry or chat title, or empty when the source is gone. */
  title: string;
  type: "chat" | "entry";
}

/**
 * A line is one of your own sentences, word for word. Dream only picks it. A
 * line you wrote is the one exception.
 */
export interface TopicLine {
  /**
   * A Dream line whose words you changed. Adding a suggestion pins it and
   * leaves this false.
   */
  edited: boolean;
  hidden: boolean;
  id: number;
  origin: TopicOrigin;
  pinned: boolean;
  /** How many sources say it. `sources` lists the newest 20. */
  sourceCount: number;
  sources: TopicLineSource[];
  /**
   * On About you: a sentence Dream picked that nobody has added or dismissed.
   * Chat does not read it. Always false on a topic's page.
   */
  suggested: boolean;
  text: string;
}

/** A topic with its lines, or About you, which has id 0 and no kind. */
export interface TopicDetail {
  hidden: boolean;
  id: number;
  kind: TopicKind | null;
  /** Hidden lines are in the list, flagged. Newest first. */
  lines: TopicLine[];
  name: string;
  note: string;
  origin: TopicOrigin | null;
  otherNames: string[];
  /** What Chat will read: built in code from the lines and the note. */
  pageText: string;
  pinned: boolean;
  /** True when the oldest lines were left out because the answer would not fit. */
  truncated: boolean;
}

export interface TopicSaveInput {
  /** Whole text of new lines of yours. */
  addLines?: string[];
  hidden?: boolean;
  /**
   * Hides Dream lines, and deletes lines you wrote. On About you, hiding a
   * suggestion dismisses it, and it does not come back.
   */
  hideLines?: number[];
  /** The topic to change. Leave it out to make a topic, with `name` and `kind`. */
  id?: number;
  kind?: TopicKind;
  /** Editing a Dream line pins it and keeps Dream's wording. */
  lineEdits?: { id: number; text: string }[];
  name?: string;
  /** The whole note. Empty text deletes it. */
  note?: string;
  /** The whole list of other names. */
  otherNames?: string[];
  /**
   * Pins Dream lines. On About you, this adds a suggestion, so Chat reads it.
   */
  pinLines?: number[];
  pinned?: boolean;
  /** Shows hidden Dream lines again. */
  showLines?: number[];
  /**
   * Unpins Dream lines. On About you, a line you added goes back to the
   * suggestions. A line you wrote is left as it is.
   */
  unpinLines?: number[];
}

function asTopicKind(value: NativeSdkJson | undefined): TopicKind {
  if (
    value === "person" ||
    value === "pet" ||
    value === "place" ||
    value === "project"
  ) {
    return value;
  }
  throw new Error("Unexpected bridge response.");
}

function asTopicOrigin(value: NativeSdkJson | undefined): TopicOrigin {
  if (value === "dream" || value === "user") {
    return value;
  }
  throw new Error("Unexpected bridge response.");
}

function asStringArray(value: NativeSdkJson | undefined): string[] {
  return asJsonArray(value).map((item) => asString(item));
}

function topicSummaryFrom(item: NativeSdkJson): TopicSummary {
  const row = asRecord(item);
  return {
    firstLine: asStringOrNull(row.firstLine),
    hasPage: asBoolean(row.hasPage),
    hidden: asBoolean(row.hidden),
    id: asNumber(row.id),
    kind: asTopicKind(row.kind),
    lastMentionedOn: asStringOrNull(row.lastMentionedOn),
    name: asString(row.name),
    origin: asTopicOrigin(row.origin),
    otherNames: asStringArray(row.otherNames),
    pinned: asBoolean(row.pinned),
    sourceCount: asNumber(row.sourceCount),
  };
}

function topicLineSourceFrom(item: NativeSdkJson): TopicLineSource {
  const row = asRecord(item);
  return {
    id: asNumber(row.id),
    saidOn: asString(row.saidOn),
    title: asString(row.title),
    type: row.type === "chat" ? "chat" : "entry",
  };
}

function topicLineFrom(item: NativeSdkJson): TopicLine {
  const row = asRecord(item);
  return {
    edited: row.edited === true,
    hidden: asBoolean(row.hidden),
    id: asNumber(row.id),
    origin: asTopicOrigin(row.origin),
    pinned: asBoolean(row.pinned),
    sourceCount: asNumber(row.sourceCount),
    sources: asJsonArray(row.sources).map(topicLineSourceFrom),
    suggested: row.suggested === true,
    text: asString(row.text),
  };
}

/** Every topic, newest mention first. Memory builds only. */
export async function listTopics(): Promise<TopicList> {
  const response = asRecord(await invoke("memory.topics", {}));
  return {
    topics: asJsonArray(response.topics).map(topicSummaryFrom),
    truncated: asBoolean(response.truncated),
  };
}

/** One topic with its lines and page text. Id 0 is About you. */
export async function getTopic(id: number): Promise<TopicDetail> {
  const row = asRecord(await invoke("memory.topic", { id }));
  return {
    hidden: asBoolean(row.hidden),
    id: asNumber(row.id),
    kind: row.kind === null ? null : asTopicKind(row.kind),
    lines: asJsonArray(row.lines).map(topicLineFrom),
    name: asString(row.name),
    note: asString(row.note),
    origin: row.origin === null ? null : asTopicOrigin(row.origin),
    otherNames: asStringArray(row.otherNames),
    pageText: asString(row.pageText),
    pinned: asBoolean(row.pinned),
    truncated: row.truncated === true,
  };
}

/**
 * Applies every change in one write and answers with the topic's id. With no
 * `id` it makes a topic of yours from `name` and `kind`. A name another topic
 * has is refused as `handler_failed: NameTaken`.
 */
export async function saveTopic(input: TopicSaveInput): Promise<number> {
  const payload: { [key: string]: NativeSdkJson } = {};
  if (input.id !== undefined) {
    payload.id = input.id;
  }
  if (input.name !== undefined) {
    payload.name = input.name;
  }
  if (input.kind !== undefined) {
    payload.kind = input.kind;
  }
  if (input.otherNames !== undefined) {
    payload.otherNames = input.otherNames;
  }
  if (input.pinned !== undefined) {
    payload.pinned = input.pinned;
  }
  if (input.hidden !== undefined) {
    payload.hidden = input.hidden;
  }
  if (input.note !== undefined) {
    payload.note = input.note;
  }
  if (input.lineEdits !== undefined) {
    payload.lineEdits = input.lineEdits.map((edit) => ({
      id: edit.id,
      text: edit.text,
    }));
  }
  if (input.hideLines !== undefined) {
    payload.hideLines = input.hideLines;
  }
  if (input.showLines !== undefined) {
    payload.showLines = input.showLines;
  }
  if (input.pinLines !== undefined) {
    payload.pinLines = input.pinLines;
  }
  if (input.unpinLines !== undefined) {
    payload.unpinLines = input.unpinLines;
  }
  if (input.addLines !== undefined) {
    payload.addLines = input.addLines;
  }
  const response = asRecord(await invoke("memory.topicSave", payload));
  return asNumber(response.id);
}

/** Folds `from` into `into` and deletes `from`. Answers with `into`'s id. */
export async function mergeTopics(into: number, from: number): Promise<number> {
  const response = asRecord(await invoke("memory.topicMerge", { from, into }));
  return asNumber(response.id);
}

/**
 * Deletes a topic you made, or hides a topic Dream made so it is not made
 * again. Answers `deleted: true` for the first and `false` for the second.
 */
export async function deleteTopic(id: number): Promise<{ deleted: boolean }> {
  const response = asRecord(await invoke("memory.topicDelete", { id }));
  return { deleted: asBoolean(response.deleted) };
}

function asJsonArray(value: NativeSdkJson | undefined): NativeSdkJson[] {
  if (!Array.isArray(value)) {
    throw new Error("Unexpected bridge response.");
  }
  return value;
}

function memorySearchHitFrom(item: NativeSdkJson): MemorySearchHit {
  const row = asRecord(item);
  return {
    excerpt: asString(row.excerpt),
    lastMentionedOn: asStringOrNull(row.lastMentionedOn),
    matched: asMemorySearchMatch(row.matched),
    name: asString(row.name),
    topicId: asNumber(row.topicId),
  };
}

function asMemorySearchMatch(
  value: NativeSdkJson | undefined
): MemorySearchMatch {
  if (
    value === "line" ||
    value === "name" ||
    value === "note" ||
    value === "otherName"
  ) {
    return value;
  }
  throw new Error("Unexpected bridge response.");
}

export function onDreamFailed(
  callback: (payload: { message: string }) => void
): () => void {
  return onWindowEvent("dream:failed", (detail) => {
    try {
      const record = asRecord(detail);
      callback({ message: asString(record.message) });
    } catch {
      // Ignore a malformed window event.
    }
  });
}

// --- app lock ---

/** Whether FileVault encrypts this Mac's disk; "unknown" when it cannot be read. */
export type FileVaultState = "off" | "on" | "unknown";

export interface LockStatus {
  enabled: boolean;
  encrypted: boolean;
  fileVault: FileVaultState;
  idleTimeoutMs: number;
  /**
   * Which journal is open, for `openJournal` in `lib/pending-deletes.ts`. Empty
   * when Sage could not read or save it.
   */
  journalId: string;
  passwordSet: boolean;
  /** This session was unlocked with the recovery key, so no current password is asked for. */
  recoveredSession: boolean;
  /** The recovery key was just used, so Sage owes a new one. */
  recoveryKeyRotate: boolean;
  /** A recovery key can unlock the journal when Touch ID cannot. */
  recoveryKeySet: boolean;
  scrubbing: boolean;
  securing: boolean;
  touchIdAvailable: boolean;
  /** Touch ID works right now: the sensor is there, enrolled, and reachable. */
  touchIdBiometrics: boolean;
  touchIdEnabled: boolean;
  /**
   * This Mac has a Touch ID sensor with a finger enrolled, even when it cannot
   * be used at the moment, such as with the lid closed over an external display.
   */
  touchIdHardware: boolean;
  unlocked: boolean;
  /** Milliseconds left before Zig accepts another guess; 0 when there is no wait. */
  waitRemainingMs: number;
}

function asFileVaultState(value: unknown): FileVaultState {
  return value === "on" || value === "off" ? value : "unknown";
}

export async function getLockStatus(): Promise<LockStatus> {
  const response = asRecord(await invoke("lock.status", {}));
  return {
    enabled: asBoolean(response.enabled),
    encrypted: asBoolean(response.encrypted),
    fileVault: asFileVaultState(response.fileVault),
    idleTimeoutMs: asNumber(response.idleTimeoutMs),
    journalId: asString(response.journalId),
    passwordSet: asBoolean(response.passwordSet),
    recoveredSession: asBoolean(response.recoveredSession),
    recoveryKeyRotate: asBoolean(response.recoveryKeyRotate),
    recoveryKeySet: asBoolean(response.recoveryKeySet),
    scrubbing: asBoolean(response.scrubbing),
    securing: asBoolean(response.securing),
    touchIdAvailable: asBoolean(response.touchIdAvailable),
    touchIdBiometrics: asBoolean(response.touchIdBiometrics),
    touchIdEnabled: asBoolean(response.touchIdEnabled),
    touchIdHardware: asBoolean(response.touchIdHardware),
    unlocked: asBoolean(response.unlocked),
    waitRemainingMs: asNumber(response.waitRemainingMs),
  };
}

export async function setLockIdleTimeout(idleTimeoutMs: number): Promise<void> {
  await invoke("lock.setIdleTimeout", { idleTimeoutMs });
}

/** Answers `lock:pending`: the page saved what it could, so Sage locks now. */
export async function lockSaved(): Promise<void> {
  await invoke("lock.saved", {});
}

/** Answers `quit:pending`: the page saved what it could, so Sage quits now. */
export async function quitSaved(): Promise<void> {
  await invoke("quit.saved", {});
}

export async function unlockWithPassword(password: string): Promise<void> {
  await invoke("lock.unlock", { password });
}

export async function unlockWithTouchId(): Promise<void> {
  await invoke("lock.unlockTouchId", {});
}

/// For a journal whose Keychain copy is lost, or whose owner forgot the
/// password. Shares the password's wrong-guess wait. `touchIdKeyMissing` is
/// true when the journal is open but Sage could not store the copy that Touch
/// ID needs.
export async function unlockWithRecoveryKey(
  recoveryKey: string
): Promise<{ touchIdKeyMissing: boolean }> {
  const response = asRecord(
    await invoke("lock.unlockRecoveryKey", { recoveryKey })
  );
  return { touchIdKeyMissing: asBoolean(response.touchIdKeyMissing) };
}

export async function setLockPassword(input: {
  current: string | null;
  next: string;
}): Promise<void> {
  await invoke("lock.setPassword", {
    current: input.current,
    next: input.next,
  });
}

export async function disableLock(password: string | null): Promise<void> {
  await invoke("lock.disable", { password });
}

/// Remove the password and keep Touch ID as the way in. The password is the
/// proof, except after an unlock with the recovery key. An encrypted journal
/// with no recovery key yet needs a new one that came from `requestRecoveryKey`.
export async function removeLockPassword(input: {
  password: string | null;
  recoveryKey: string | null;
}): Promise<void> {
  await invoke("lock.removePassword", {
    password: input.password,
    recoveryKey: input.recoveryKey,
  });
}

/// Turn Touch ID on or off. Both need the current password when one is set,
/// except that turning it on needs none after an unlock with the recovery key.
/// Turning it off with no password shows a system prompt, and the promise
/// settles when the sheet does.
export async function setTouchIdEnabled(
  enabled: boolean,
  password: string | null = null
): Promise<void> {
  await invoke("lock.setTouchId", { enabled, password });
}

/// With a password set, the password proves who is asking. With Touch ID as
/// the only method there is none, so the journal is wrapped by the recovery
/// key that `requestRecoveryKey` returned and the person typed back.
export type EnableEncryptionInput =
  | { password: string }
  | { recoveryKey: string };

export async function enableEncryption(
  input: EnableEncryptionInput
): Promise<void> {
  await invoke("encryption.enable", input);
}

/// With no password set, the promise settles when the system sheet does.
export async function disableEncryption(
  password: string | null
): Promise<void> {
  await invoke("encryption.disable", { password });
}

/// Ask Sage for a new recovery key. The password proves who is asking; with
/// no password the promise settles when the system sheet does. Sage keeps the
/// key until it comes back through `enableEncryption`, `removeLockPassword`,
/// or `saveRecoveryKey`, so the page can show a key but never choose one.
export async function requestRecoveryKey(
  password: string | null
): Promise<string> {
  const response = asRecord(
    await invoke("encryption.newRecoveryKey", { password })
  );
  return asString(response.recoveryKey);
}

/// Replace the recovery key with the one `requestRecoveryKey` returned.
export async function saveRecoveryKey(recoveryKey: string): Promise<void> {
  await invoke("encryption.saveRecoveryKey", { recoveryKey });
}

/// Finish securing the journal. `encryptionKept` is true when encryption was
/// being removed and stays on, because a field is damaged.
export async function runEncryptionScrub(): Promise<{
  encryptionKept: boolean;
}> {
  const response = asRecord(await invoke("encryption.scrub", {}));
  return { encryptionKept: asBooleanOrNull(response.encryptionKept) === true };
}

export async function listOllamaModels(): Promise<string[]> {
  const response = asRecord(await invoke("ollama.models", {}));
  const { models } = response;
  if (!Array.isArray(models)) {
    throw new Error("Unexpected bridge response.");
  }
  return models.map((item) => asString(item));
}

function asModelChoice(value: NativeSdkJson | undefined): ModelChoice {
  const record = asRecord(value ?? null);
  const source = asString(record.source);
  if (source !== "default" && source !== "env" && source !== "saved") {
    throw new Error("Unexpected bridge response.");
  }
  return { name: asString(record.name), source };
}

function asModelSettings(value: NativeSdkJson): ModelSettings {
  const response = asRecord(value);
  const chat = asRecord(response.chat ?? null);
  const defaults = asRecord(response.defaults ?? null);
  const { embedModels } = response;
  if (!Array.isArray(embedModels)) {
    throw new Error("Unexpected bridge response.");
  }
  return {
    chat: {
      contextLength: asNumberOrNull(chat.contextLength),
      model: asStringOrNull(chat.model),
      thinking: asBooleanOrNull(chat.thinking),
    },
    defaults: {
      embedModel: asString(defaults.embedModel),
      summaryModel: asString(defaults.summaryModel),
      tidyModel: asString(defaults.tidyModel),
    },
    embedModel: asModelChoice(response.embedModel),
    embedModels: embedModels.map((item) => {
      const entry = asRecord(item);
      return { family: asString(entry.family), tag: asString(entry.tag) };
    }),
    summaryModel: asModelChoice(response.summaryModel),
    tidyModel: asModelChoice(response.tidyModel),
  };
}

/** The models each Settings picker shows, and what a new chat starts with. */
export async function getModelSettings(): Promise<ModelSettings> {
  return asModelSettings(await invoke("settings.models", {}));
}

/**
 * Saves the fields `patch` names. Null goes back to the default. Answers the
 * settings as they now are.
 */
export async function saveModelSettings(
  patch: ModelSettingsPatch
): Promise<ModelSettings> {
  const payload: { [key: string]: NativeSdkJson } = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      payload[key] = value;
    }
  }
  return asModelSettings(await invoke("settings.saveModels", payload));
}

/**
 * Switches Dream's embedding model to `family`. The core stops Dream and
 * clears the old vectors, and the stale pass embeds everything again.
 */
export async function switchEmbedModel(family: string): Promise<ModelSettings> {
  return asModelSettings(await invoke("dream.switchEmbedModel", { family }));
}

/** Every pulled model with what it can do. Empty while local AI is down. */
export async function getModelInfo(): Promise<ModelInfo[]> {
  const response = asRecord(await invoke("ollama.modelInfo", {}));
  const { models } = response;
  if (!Array.isArray(models)) {
    throw new Error("Unexpected bridge response.");
  }
  return models.map((item) => {
    const model = asRecord(item);
    return {
      completion: asBoolean(model.completion),
      embedding: asBoolean(model.embedding),
      name: asString(model.name),
      skipsThinking: asBoolean(model.skipsThinking),
      thinking: asBoolean(model.thinking),
    };
  });
}

// Local AI is down: the core starts Sage's bundled server and answers once
// `/api/tags` replies, so a resolved call means the server is up.
export async function startOllamaServer(): Promise<void> {
  await invoke("ollama.start", {});
}

export interface SystemHardware {
  chipName: string;
  cpuCores: number;
  ramGb: number;
}

export async function getSystemHardware(): Promise<SystemHardware> {
  const response = asRecord(await invoke("system.hardware", {}));
  return {
    chipName: asString(response.chipName),
    cpuCores: asNumber(response.cpuCores),
    ramGb: asNumber(response.ramGb),
  };
}

export interface OllamaPullProgress {
  active: boolean;
  cancelled: boolean;
  completed: number;
  done: boolean;
  failed: boolean;
  model: string;
  status: string;
  total: number;
}

export async function pullOllamaModel(name: string): Promise<void> {
  await invoke("ollama.pull", { name });
}

export async function getOllamaPull(): Promise<OllamaPullProgress | null> {
  const response = asRecord(await invoke("ollama.pulls", {}));
  if (response.pull === null) {
    return null;
  }
  const pull = asRecord(response.pull);
  return {
    active: asBoolean(pull.active),
    cancelled: asBoolean(pull.cancelled),
    completed: asNumber(pull.completed),
    done: asBoolean(pull.done),
    failed: asBoolean(pull.failed),
    model: asString(pull.model),
    status: asString(pull.status),
    total: asNumber(pull.total),
  };
}

export async function cancelOllamaPull(): Promise<void> {
  await invoke("ollama.pullCancel", {});
}

export async function deleteOllamaModel(name: string): Promise<void> {
  await invoke("ollama.delete", { name });
}

// --- first-launch setup ---

export interface OllamaSetupStatus {
  /** The embedding model name Sage looks for, from `SAGE_EMBED_MODEL` or the default. */
  embedModel: string;
  /**
   * Sage's bundled local AI files are present, running or not. `false` means
   * the app is damaged, and the person has to reinstall Sage.
   */
  installed: boolean;
  /** Local AI answers `/api/tags`. */
  running: boolean;
  /** The summary and chat model name Sage looks for, from `SAGE_SUMMARY_MODEL` or the default. */
  summaryModel: string;
}

export async function getOllamaSetupStatus(): Promise<OllamaSetupStatus> {
  const response = asRecord(await invoke("ollama.setupStatus", {}));
  return {
    embedModel: asString(response.embedModel),
    installed: asBoolean(response.installed),
    running: asBoolean(response.running),
    summaryModel: asString(response.summaryModel),
  };
}

/** Where setup stands. Missing means Sage has not decided yet. */
export type OnboardingState = "active" | "done" | "skipped";

/** The screen setup was on, so a restart or a refresh opens it again. */
export type OnboardingStep =
  | "all_set"
  | "import"
  | "local_ai"
  | "protect"
  | "welcome";

/** How the person chose to unlock Sage on the Protect screen. */
export type UnlockMethod = "password" | "touch_id";

export interface OnboardingStatus {
  /** Model names still to download, in order. */
  downloads: string[];
  encrypt: boolean;
  method: UnlockMethod | null;
  /** Setup was finished or skipped in this launch, so no reminder shows yet. */
  ranSetupThisLaunch: boolean;
  /** When the last reminder showed, in milliseconds since the epoch; 0 for none. */
  reminderLastAtMs: number;
  /** A reminder already showed in this launch. */
  reminderShownThisLaunch: boolean;
  remindersOff: boolean;
  remindersShown: number;
  state: OnboardingState | null;
  step: OnboardingStep;
}

const onboardingStates: readonly OnboardingState[] = [
  "active",
  "done",
  "skipped",
];
const onboardingSteps: readonly OnboardingStep[] = [
  "all_set",
  "import",
  "local_ai",
  "protect",
  "welcome",
];
const unlockMethods: readonly UnlockMethod[] = ["password", "touch_id"];

function oneOf<T extends string>(
  options: readonly T[],
  value: NativeSdkJson | undefined
): T | null {
  return options.find((option) => option === value) ?? null;
}

export async function getOnboardingStatus(): Promise<OnboardingStatus> {
  const response = asRecord(await invoke("onboarding.status", {}));
  const downloads = Array.isArray(response.downloads)
    ? response.downloads.map((item) => asString(item))
    : [];
  return {
    downloads,
    encrypt: asBoolean(response.encrypt),
    method: oneOf(unlockMethods, response.method),
    ranSetupThisLaunch: asBoolean(response.ranSetupThisLaunch),
    reminderLastAtMs: asNumber(response.reminderLastAtMs),
    reminderShownThisLaunch: asBoolean(response.reminderShownThisLaunch),
    remindersOff: asBoolean(response.remindersOff),
    remindersShown: asNumber(response.remindersShown),
    state: oneOf(onboardingStates, response.state),
    step: oneOf(onboardingSteps, response.step) ?? "welcome",
  };
}

export interface OnboardingUpdate {
  downloads?: string[];
  encrypt?: boolean;
  method?: UnlockMethod;
  state?: OnboardingState;
  step?: OnboardingStep;
}

/** Save part of the setup state. The core checks every value and refuses a bad one. */
export async function saveOnboarding(update: OnboardingUpdate): Promise<void> {
  const payload: { [key: string]: NativeSdkJson } = {};
  if (update.downloads !== undefined) {
    payload.downloads = update.downloads;
  }
  if (update.encrypt !== undefined) {
    payload.encrypt = update.encrypt;
  }
  if (update.method !== undefined) {
    payload.method = update.method;
  }
  if (update.state !== undefined) {
    payload.state = update.state;
  }
  if (update.step !== undefined) {
    payload.step = update.step;
  }
  await invoke("onboarding.save", payload);
}

/** Count a reminder at the moment its dialog opens. */
export async function markReminderShown(): Promise<void> {
  await invoke("onboarding.reminderShown", {});
}

/** Don't ask again. */
export async function turnRemindersOff(): Promise<void> {
  await invoke("onboarding.remindersOff", {});
}

export interface ChatConversationMeta {
  id: number;
  title: string;
  updatedAt: string;
}

export interface ChatConversation extends ChatConversationMeta {
  contextLength: number | null;
  createdAt: string;
  /**
   * The eve stream version the saved events use: 26 for a chat saved before
   * eve 1.0 that Chat has not converted yet, 27 otherwise.
   */
  eventFormat: number;
  events: unknown[];
  eveSessionId: string | null;
  model: string;
  streamIndex: number;
  thinking: boolean | null;
}

export async function chatList(): Promise<ChatConversationMeta[]> {
  const response = asRecord(await invoke("chat.list", {}));
  const { conversations } = response;
  if (!Array.isArray(conversations)) {
    throw new Error("Unexpected bridge response.");
  }
  return conversations.map((item) => {
    const row = asRecord(item);
    return {
      id: asNumber(row.id),
      title: asString(row.title),
      updatedAt: asString(row.updatedAt),
    };
  });
}

/** Chats saved before eve 1.0 whose events Chat has not converted yet. */
export async function chatUnconvertedIds(): Promise<number[]> {
  const { unconverted } = asRecord(await invoke("chat.list", {}));
  if (!Array.isArray(unconverted)) {
    throw new Error("Unexpected bridge response.");
  }
  return unconverted.map(asNumber);
}

export async function chatGet(id: number): Promise<ChatConversation> {
  let offset = 0;
  const events: unknown[] = [];
  let meta: Omit<ChatConversation, "events"> | null = null;
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: paged reads are sequential — each page's offset is the prior page's nextSeq
    const response = asRecord(await invoke("chat.get", { id, offset }));
    if (!meta) {
      meta = {
        contextLength: asNumberOrNull(response.contextLength),
        createdAt: asString(response.createdAt),
        eventFormat: asNumber(response.eventFormat),
        eveSessionId:
          response.eveSessionId === null
            ? null
            : asString(response.eveSessionId),
        id: asNumber(response.id),
        model: asString(response.model),
        streamIndex: asNumber(response.streamIndex),
        thinking: asBooleanOrNull(response.thinking),
        title: asString(response.title),
        updatedAt: asString(response.updatedAt),
      };
    }
    if (!Array.isArray(response.events)) {
      throw new Error("Unexpected bridge response.");
    }
    events.push(...response.events);
    if (asBoolean(response.done)) {
      break;
    }
    offset = asNumber(response.nextSeq);
  }
  return { ...meta, events };
}

/**
 * The core keeps one chunked chat save at a time, so a save waits for the one
 * before it to finish. A conversion and a reply's save never mix chunks.
 */
let chatSaveQueue: Promise<unknown> = Promise.resolve();

function queueChatSave<T>(run: () => Promise<T>): Promise<T> {
  const next = chatSaveQueue.catch(() => undefined).then(run);
  chatSaveQueue = next;
  return next;
}

async function sendChatSaveChunks(
  events: string,
  id: number | null,
  fields: Record<string, NativeSdkJson>
): Promise<number> {
  let offset = 0;
  let savedId = id;
  const eventBytes = encoder.encode(events);
  const totalBytes = eventBytes.byteLength;
  for (;;) {
    const chunk = sliceUtf8Bytes(eventBytes, offset, chunkBytes);
    const done = offset + chunk.byteLength >= totalBytes;
    let result: NativeSdkJson;
    try {
      // biome-ignore lint/performance/noAwaitInLoops: chunked writes are sequential — each chunk's offset depends on the prior chunk's bytes written
      result = await invoke("chat.save", {
        ...fields,
        chunk: chunk.text,
        done,
        id: savedId,
        offset,
      });
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes("ChatEventTooLarge")
      ) {
        throw new Error(
          "A single chat event is too large to save (over 128 KB).",
          { cause: error }
        );
      }
      throw error;
    }
    const response = asRecord(result);
    if (response.id !== null) {
      savedId = asNumber(response.id);
    }
    if (done) {
      if (savedId === null) {
        throw new Error("Save did not return a conversation id.");
      }
      return savedId;
    }
    offset += chunk.byteLength;
  }
}

export function chatSave(input: {
  baseSeq: number;
  contextLength: number;
  eveSessionId: string | null;
  events: string;
  id: number | null;
  model: string;
  streamIndex: number;
  thinking: boolean;
  title: string;
}): Promise<number> {
  return queueChatSave(() =>
    sendChatSaveChunks(input.events, input.id, {
      baseSeq: input.baseSeq,
      contextLength: input.contextLength,
      eveSessionId: input.eveSessionId,
      model: input.model,
      streamIndex: input.streamIndex,
      thinking: input.thinking,
      title: input.title,
    })
  );
}

/**
 * Replaces a saved chat's events with the same transcript in eve 1.0's event
 * format. The core keeps the chat's place in the list and each event's time,
 * and indexes its messages again.
 */
export async function chatConvert(id: number, events: string): Promise<void> {
  await queueChatSave(() =>
    sendChatSaveChunks(events, id, { baseSeq: 0, convert: true })
  );
}

export async function chatSavePrefs(input: {
  contextLength: number;
  id: number;
  model: string;
  thinking: boolean;
}): Promise<void> {
  await invoke("chat.savePrefs", {
    contextLength: input.contextLength,
    id: input.id,
    model: input.model,
    thinking: input.thinking,
  });
}

export async function chatRename(input: {
  id: number;
  title: string;
}): Promise<void> {
  await invoke("chat.rename", {
    id: input.id,
    title: input.title,
  });
}

export async function chatDelete(id: number): Promise<void> {
  await invoke("chat.delete", { id });
}

export type ChatAgentStatusKind =
  | "down"
  | "missing_build"
  | "missing_node"
  | "port_busy"
  | "ready"
  | "starting";

export interface ChatAgentStatus {
  host: string | null;
  message: string;
  status: ChatAgentStatusKind;
}

export async function getChatAgent(): Promise<ChatAgentStatus> {
  const response = asRecord(await invoke("chat.agent", {}));
  return {
    host: typeof response.host === "string" ? response.host : null,
    message: asString(response.message),
    status: asChatAgentStatusKind(response.status),
  };
}

/**
 * Null while Chat cannot be reached: in a packaged app, while Sage's own Chat
 * server does not hold Chat's port. The token itself comes only in `make dev`.
 * A packaged app gives an empty string, and Sage adds the token.
 */
export async function getChatAgentToken(): Promise<string | null> {
  const { listening, token } = asRecord(await invoke("chat.agentToken", {}));
  return listening === true ? asString(token) : null;
}

function asChatHeaders(value: NativeSdkJson | undefined): [string, string][] {
  return Array.isArray(value)
    ? value.map((pair) => {
        if (!Array.isArray(pair)) {
          throw new Error("A Chat header is malformed.");
        }
        return [asString(pair[0]), asString(pair[1])];
      })
    : [];
}

/** The commands and events `lib/chat/chat-relay.ts` sends Chat requests with. */
export const chatRelayBridge: ChatRelayBridge = {
  cancel: async (id: string) => {
    await invoke("chat.requestCancel", { id });
  },
  cancelAll: async () => {
    await invoke("chat.requestCancel", { all: true });
  },
  onData: (callback) => {
    onWindowEvent("chat:data", (detail) => {
      const { data, id } = asRecord(detail);
      callback({ data: asString(data), id: asString(id) });
    });
  },
  onEnd: (callback) => {
    onWindowEvent("chat:end", (detail) => {
      const { id, ok } = asRecord(detail);
      callback({ id: asString(id), ok: ok === true });
    });
  },
  onResponse: (callback: (event: ChatRelayResponse) => void) => {
    onWindowEvent("chat:response", (detail) => {
      const { headers, id, status } = asRecord(detail);
      callback({
        headers: asChatHeaders(headers),
        id: asString(id),
        status: asNumber(status),
      });
    });
  },
  send: async (request: ChatRelayRequest) => {
    await invoke("chat.request", request);
  },
};

export interface AgentInstructions {
  builtin: string;
  user: string;
}

export async function getAgentInstructions(): Promise<AgentInstructions> {
  const response = asRecord(await invoke("agent.instructions.get", {}));
  return {
    builtin: asString(response.builtin),
    user: asString(response.user),
  };
}

export async function saveAgentInstructions(user: string): Promise<void> {
  await invoke("agent.instructions.save", { user });
}

function asChatAgentStatusKind(
  value: NativeSdkJson | undefined
): ChatAgentStatusKind {
  if (
    value === "down" ||
    value === "missing_build" ||
    value === "missing_node" ||
    value === "port_busy" ||
    value === "ready" ||
    value === "starting"
  ) {
    return value;
  }
  return "down";
}

/** Subscribe to the Sage > Settings menu item. Returns an unsubscribe. */
export function onOpenSettings(callback: () => void): () => void {
  return onWindowEvent("settings:open", () => {
    callback();
  });
}

/** Subscribe to native session-lock changes. Returns an unsubscribe. */
export function onLockChanged(callback: () => void): () => void {
  return onWindowEvent("lock:changed", () => {
    callback();
  });
}

/**
 * Subscribe to a lock that is about to happen. The core waits a moment for
 * `lockSaved` and then locks. Returns an unsubscribe.
 */
export function onLockPending(callback: () => void): () => void {
  return onWindowEvent("lock:pending", () => {
    callback();
  });
}

/**
 * Subscribe to a quit that is about to happen. The core waits a moment for
 * `quitSaved` and then quits. Returns an unsubscribe.
 */
export function onQuitPending(callback: () => void): () => void {
  return onWindowEvent("quit:pending", () => {
    callback();
  });
}

/** Subscribe to a Lock action when the app lock is off. */
export function onLockUnavailable(callback: () => void): () => void {
  return onWindowEvent("lock:unavailable", () => {
    callback();
  });
}

/** Subscribe to File > Import. Returns an unsubscribe. */
export function onJournalImport(callback: () => void): () => void {
  return onWindowEvent("journal:import", () => {
    callback();
  });
}

/** Subscribe to File > Export. Returns an unsubscribe. */
export function onJournalExport(callback: () => void): () => void {
  return onWindowEvent("journal:export", () => {
    callback();
  });
}

/**
 * Subscribe to `app.route:<route>`, a command only automation builds send.
 * Returns an unsubscribe.
 */
export function onAutomationRoute(
  callback: (path: string) => void
): () => void {
  return onWindowEvent("automation:route", (detail) => {
    if (
      detail === null ||
      typeof detail !== "object" ||
      Array.isArray(detail)
    ) {
      return;
    }
    const { path } = detail;
    if (typeof path === "string" && path.startsWith("/")) {
      callback(path);
    }
  });
}

// --- dictation ---

export type DictationUnavailableReason =
  | "engine_missing"
  | "no_english"
  | "unsupported_os";
export type MicrophoneAccess =
  | "denied"
  | "granted"
  | "restricted"
  | "undetermined";
export type SpeechModelState =
  | "checking"
  | "downloading"
  | "failed"
  | "installed"
  | "missing";

export interface SpeechModelStatus {
  /** How much of the download is done, 0 to 1, while it runs. */
  fraction: number | null;
  /** Why the download failed, when it did. */
  message: string | null;
  state: SpeechModelState;
}

export interface DictationStatus {
  /** False when this Mac cannot dictate, so no mic button shows. */
  available: boolean;
  microphone: MicrophoneAccess;
  model: SpeechModelStatus;
  reason: DictationUnavailableReason | null;
  /** The running session, if any. */
  session: number | null;
}

export interface DictationTextEvent {
  /** Text that settled since the last event. Empty when none did. */
  final: string;
  /** Starts at 1 for each session and rises by 1. A gap means a lost event. */
  seq: number;
  session: number;
  /** The whole grey tail now. It replaces the one before. */
  volatile: string;
}

export interface DictationStoppedEvent {
  /** Words for a failure. Null when the person asked or Sage locked or quit. */
  message: string | null;
  reason: DictationStopReason;
  session: number;
}

/** The error names the core sends when a dictation command fails. */
export type DictationErrorCode =
  | "DictationBusy"
  | "DictationUnavailable"
  | "Locked"
  | "MicrophoneDenied"
  | "Securing"
  | "SpeechModelChecking"
  | "SpeechModelMissing";

const dictationErrorCodes: readonly DictationErrorCode[] = [
  "DictationBusy",
  "DictationUnavailable",
  "Locked",
  "MicrophoneDenied",
  "Securing",
  "SpeechModelChecking",
  "SpeechModelMissing",
];

const microphoneAccessStates: readonly MicrophoneAccess[] = [
  "denied",
  "granted",
  "restricted",
  "undetermined",
];
const speechModelStates: readonly SpeechModelState[] = [
  "checking",
  "downloading",
  "failed",
  "installed",
  "missing",
];
const dictationUnavailableReasons: readonly DictationUnavailableReason[] = [
  "engine_missing",
  "no_english",
  "unsupported_os",
];

function oneOfRequired<T extends string>(
  options: readonly T[],
  value: NativeSdkJson | undefined
): T {
  const found = oneOf(options, value);
  if (found === null) {
    throw new Error("Unexpected bridge response.");
  }
  return found;
}

/**
 * The name the core gave a failed dictation command, such as
 * `MicrophoneDenied`. The Native SDK rejects with the code `handler_failed`
 * and the name as the message, and `invoke` wraps that error as
 * `handler_failed: MicrophoneDenied`, so this reads the message of the wrapper
 * and of what it wraps. Null for any other failure.
 */
export function dictationErrorCode(error: unknown): DictationErrorCode | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const name = handlerErrorMessage(current);
    const found = dictationErrorCodes.find((code) => code === name);
    if (found !== undefined) {
      return found;
    }
    current = current.cause;
  }
  return null;
}

function speechModelFrom(value: NativeSdkJson | undefined): SpeechModelStatus {
  const model = asRecord(value ?? null);
  return {
    fraction: asNumberOrNull(model.fraction),
    message: asStringOrNull(model.message),
    state: oneOfRequired(speechModelStates, model.state),
  };
}

export async function getDictationStatus(): Promise<DictationStatus> {
  const response = asRecord(await invoke("dictation.status", {}));
  return {
    available: asBoolean(response.available),
    microphone: oneOfRequired(microphoneAccessStates, response.microphone),
    model: speechModelFrom(response.model),
    reason:
      response.reason === null || response.reason === undefined
        ? null
        : oneOfRequired(dictationUnavailableReasons, response.reason),
    session: asNumberOrNull(response.session),
  };
}

/**
 * Starts the mic. Resolves with the session id once the core has taken the
 * request. Rejects with a `DictationErrorCode` name; read it with
 * `dictationErrorCode`.
 */
export async function startDictation(): Promise<number> {
  const response = asRecord(await invoke("dictation.start", {}));
  return asNumber(response.session);
}

/**
 * Stops a session. Without `discard`, the core finishes the words it already
 * heard and sends them before the stopped event. With it, the session ends at
 * once and sends no more text.
 */
export async function stopDictation(
  session: number,
  discard: boolean
): Promise<void> {
  await invoke("dictation.stop", { discard, session });
}

/** Opens System Settings at Privacy & Security > Microphone. */
export async function openDictationSettings(): Promise<void> {
  await invoke("dictation.openSettings", {});
}

/** Starts the speech model download. Progress shows in `getDictationStatus`. */
export async function downloadSpeechModel(): Promise<boolean> {
  const response = asRecord(await invoke("dictation.downloadModel", {}));
  return asBoolean(response.started);
}

/** Asks the summary model to tidy dictated or selected text. */
export async function tidyText(text: string): Promise<string> {
  const response = asRecord(await invoke("journal.tidy", { text }));
  return asString(response.text);
}

// The dictation events parse inside `try` and call the callback outside it, so
// an error in the callback is not taken for a malformed event.
export function onDictationStarted(
  callback: (payload: { session: number }) => void
): () => void {
  return onWindowEvent("dictation:started", (detail) => {
    let payload: { session: number };
    try {
      payload = { session: asNumber(asRecord(detail).session) };
    } catch {
      // Ignore a malformed window event.
      return;
    }
    callback(payload);
  });
}

export function onDictationText(
  callback: (payload: DictationTextEvent) => void
): () => void {
  return onWindowEvent("dictation:text", (detail) => {
    let payload: DictationTextEvent;
    try {
      const record = asRecord(detail);
      payload = {
        final: asString(record.final),
        seq: asNumber(record.seq),
        session: asNumber(record.session),
        volatile: asString(record.volatile),
      };
    } catch {
      // Ignore a malformed window event.
      return;
    }
    callback(payload);
  });
}

export function onDictationStopped(
  callback: (payload: DictationStoppedEvent) => void
): () => void {
  return onWindowEvent("dictation:stopped", (detail) => {
    let payload: DictationStoppedEvent;
    try {
      const record = asRecord(detail);
      payload = {
        message: asStringOrNull(record.message),
        // A reason this page does not know still ends the session.
        reason:
          dictationStopReasons.find((reason) => reason === record.reason) ??
          "engine_failed",
        session: asNumber(record.session),
      };
    } catch {
      // Ignore a malformed window event.
      return;
    }
    callback(payload);
  });
}

function onWindowEvent(
  name: string,
  callback: (detail: NativeSdkJson) => void
): () => void {
  const { zero } = window;
  if (!zero?.on) {
    return () => undefined;
  }
  return zero.on(name, callback);
}

export function todayDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function countWords(text: string): number {
  const parts = text.trim().split(whitespacePattern);
  if (parts.length === 1 && parts[0] === "") {
    return 0;
  }
  return parts.length;
}
