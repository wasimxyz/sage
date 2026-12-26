import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

import {
  countWords,
  deleteEntry,
  generateChatEmbeddings,
  generateEmbeddings,
  generateLineEmbedding,
  generateSummaryEmbedding,
  getEntry,
  getOllamaStatus,
  hasNativeBridge,
  type JournalEntryMeta,
  listEntries,
  listPendingEmbeddings,
  type PendingEmbeddings,
  saveEntry,
  todayDate,
  waitForNativeBridge,
} from "@/bridge";
import { preloadChatLayout } from "@/components/chat-layout-loader";
import {
  type EditorAdapter,
  type EditorSelection,
  type EntryActions,
  type EntryContextValue,
  type JournalActions,
  type JournalEntriesState,
  JournalStateProvider,
  type JournalViewState,
  type Section,
} from "@/components/journal-context";
import { useMemoryFeature } from "@/components/memory-feature-provider";
import { useSettings } from "@/components/settings-context";
import { useHiddenIds } from "@/hooks/use-hidden-ids";
import { registerBeforeLock } from "@/lib/before-lock";
import { createChatIndexQueue } from "@/lib/chat/chat-index-queue";
import { onChatConverted } from "@/lib/chat/convert-stored-chats";
import { deleteFailure } from "@/lib/delete-errors";
import { handlerErrorMessage } from "@/lib/handler-errors";
import { leaveOnceSaved } from "@/lib/leave-entry";
import type { ParsedImport } from "@/lib/parse-markdown";
import {
  type CommitResult,
  commitAll,
  discardAll,
  isHidden,
  onCommitted,
  restore,
} from "@/lib/pending-deletes";
import { entryKeptOpen, saveFailureMessage } from "@/lib/save-errors";
import { type ChatTabSection, chatTabSection } from "@/lib/sidebar-tab";
import { createSummaryEmbedQueue } from "@/lib/summary-embed-queue";
import { deleteWithUndo, toastTitle } from "@/lib/undoable-delete";

const autosaveMs = 1000;
// Toast ids for a failed save and for a way out it stopped.
const entryNotSavedToast = "entry-not-saved";
const entryKeptOpenToast = "entry-kept-open";
const embedDelayMs = 30_000;
const staleEmbeddingRetryMs = 15_000;
const emptyMeta = {};
/** A new entry that has not saved yet. */
const draftSelection: EditorSelection = { kind: "draft" };

/** The real delete for one entry. The pending-delete store also runs it after a relaunch. */
async function commitEntryDelete(id: number): Promise<CommitResult> {
  try {
    await deleteEntry(id);
    return "done";
  } catch (error) {
    const failure = deleteFailure(error);
    if (failure === "locked") {
      return "retry";
    }
    if (failure === "missing") {
      return "done";
    }
    toast.error(handlerErrorMessage(error) || "Could not delete this entry.");
    return "failed";
  }
}

function clearSaveToasts(): void {
  toast.dismiss(entryNotSavedToast);
  toast.dismiss(entryKeptOpenToast);
}

function isDataWipePaused(ref: { current: boolean }): boolean {
  return ref.current;
}

async function saveImportedEntries(
  incoming: ParsedImport[],
  isWipePaused: () => boolean,
  loadEntries: () => Promise<void>
): Promise<number[]> {
  const ids: number[] = [];
  try {
    for (const entry of incoming) {
      if (isWipePaused()) {
        throw new Error("Import paused for data deletion.");
      }
      // biome-ignore lint/performance/noAwaitInLoops: Zig keeps one chunked save session, so imports must stay sequential
      const saved = await saveEntry({
        body: entry.body,
        date: entry.date,
        format: "markdown",
        id: null,
        title: entry.title.trim() || "Untitled",
        wordCount: entry.wordCount,
      });
      ids.push(saved.id);
    }
  } catch (error) {
    if (ids.length > 0) {
      await loadEntries();
      throw new Error(
        ids.length === 1
          ? `Imported 1 of ${incoming.length} entries.`
          : `Imported ${ids.length} of ${incoming.length} entries.`,
        { cause: error }
      );
    }
    throw error;
  }
  return ids;
}

export function JournalProvider({ children }: { children: ReactNode }) {
  const { memoryEnabled } = useMemoryFeature();
  // Going to another screen closes the Settings dialog over it.
  const {
    actions: { setOpen: setSettingsOpen },
  } = useSettings();
  // Sage opens on Chat, with a new chat.
  const [section, setSection] = useState<Section>("chat");
  const [entries, setEntries] = useState<JournalEntryMeta[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  // Journal always holds an entry. The first visit finds a new one, which
  // saves only once the owner types in it.
  const [selection, setSelection] = useState<EditorSelection>(draftSelection);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(todayDate());
  const [updatedAt, setUpdatedAt] = useState("");
  const [entryLoading, setEntryLoading] = useState(false);
  const [editorReady, setEditorReady] = useState(false);
  const [editorGeneration, setEditorGeneration] = useState(0);

  const selectionRef = useRef(selection);
  const entriesRef = useRef(entries);
  const loadingListRef = useRef(loadingList);
  // The screen the Chat tab goes back to: Chat, or Memories.
  const chatTabSectionRef = useRef<ChatTabSection>("chat");
  const titleRef = useRef(title);
  const dateRef = useRef(date);
  const idRef = useRef<number | null>(null);
  // Whose text the editor holds: an entry id, null for a new draft, undefined
  // before anything has loaded. A save goes out only when this matches idRef.
  const editorEntryIdRef = useRef<number | null | undefined>(undefined);
  const dirtyRef = useRef<boolean>(false);
  // The last save was refused. Dirty alone does not say so: a key typed while
  // a save is on its way makes the entry dirty again, though that save worked.
  // Only a save that worked clears this. Two ways out can wait at once, and
  // clearing it as a save starts would hide a refusal from the other one.
  const saveRefusedRef = useRef<boolean>(false);
  // Counts the ways out of the open entry, so an older one can tell.
  const leaveCountRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const embedTimerRef = useRef<number | null>(null);
  const pendingEmbedIdsRef = useRef(new Set<number>());
  const loadGenRef = useRef(0);
  const loadedKeyRef = useRef<string | null>(null);
  const persistChainRef = useRef(Promise.resolve());
  const embedChainRef = useRef(Promise.resolve());
  const adapterRef = useRef<EditorAdapter | null>(null);
  const beforeLeaveRef = useRef<(() => boolean) | null>(null);
  const persistRef = useRef<() => Promise<void>>(async () => undefined);
  const embedEntryRef = useRef<(id: number) => Promise<void>>(
    async () => undefined
  );
  const enqueueEmbedRef = useRef<(id: number) => void>(() => undefined);
  const scheduleEmbedRef = useRef<() => void>(() => undefined);
  const staleEmbeddingPassRef = useRef<() => Promise<boolean>>(
    async () => false
  );
  const staleEmbeddingRetryTimerRef = useRef<number | null>(null);
  const dataWipePausedRef = useRef(false);
  const activeImportsRef = useRef(0);
  const importIdleWaitersRef = useRef<Array<() => void>>([]);
  // False once Sage locks and this provider unmounts. The next one, after the
  // unlock, embeds what is left, so this one must not go on beside it.
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);

  useEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  useEffect(() => {
    loadingListRef.current = loadingList;
  }, [loadingList]);

  // Rows waiting out their undo window stay out of the list. When a delete
  // finishes, the list drops its copy too.
  const hiddenEntryIds = useHiddenIds("entry");
  const visibleEntries = useMemo(
    () =>
      hiddenEntryIds.size === 0
        ? entries
        : entries.filter((entry) => !hiddenEntryIds.has(entry.id)),
    [entries, hiddenEntryIds]
  );
  useEffect(
    () =>
      onCommitted((kind, id) => {
        if (kind === "entry") {
          setEntries((current) => current.filter((entry) => entry.id !== id));
        }
      }),
    []
  );

  // The Chat tab returns to the screen last open in it.
  useEffect(() => {
    if (section === "chat" || section === "memories") {
      chatTabSectionRef.current = section;
    }
  }, [section]);

  useEffect(() => {
    titleRef.current = title;
    dateRef.current = date;
  }, [title, date]);

  const applySaved = useCallback((meta: JournalEntryMeta) => {
    setEntries((current) => {
      const without = current.filter((entry) => entry.id !== meta.id);
      return [meta, ...without].sort((a, b) => {
        if (a.date === b.date) {
          return b.id - a.id;
        }
        return a.date < b.date ? 1 : -1;
      });
    });
    setSelection((current) =>
      current?.kind === "id" && current.id === meta.id
        ? current
        : { id: meta.id, kind: "id" }
    );
  }, []);

  const persist = useCallback(async () => {
    const adapter = adapterRef.current;
    if (
      isDataWipePaused(dataWipePausedRef) ||
      !(adapter?.isReady() && dirtyRef.current)
    ) {
      return;
    }
    dirtyRef.current = false;
    const entryId = idRef.current;
    // The editor still shows another entry, as after one that failed to open.
    // Saving would put that text under this id.
    if (editorEntryIdRef.current !== entryId) {
      toast.error(
        "This entry did not open, so Sage did not save your changes.",
        {
          id: "entry-not-open",
        }
      );
      return;
    }
    const body = adapter.getBody();
    const wordCount = countWords(adapter.getText());
    const nextTitle = titleRef.current.trim() || "Untitled";
    try {
      const saved = await saveEntry({
        body,
        date: dateRef.current,
        format: "markdown",
        id: entryId,
        title: nextTitle,
        wordCount,
      });
      idRef.current = saved.id;
      // A draft's first save gives the text its id.
      if (editorEntryIdRef.current === entryId) {
        editorEntryIdRef.current = saved.id;
      }
      const nextUpdatedAt =
        saved.updatedAt.length > 0 ? saved.updatedAt : new Date().toISOString();
      setUpdatedAt(nextUpdatedAt);
      applySaved({
        date: dateRef.current,
        format: "markdown",
        id: saved.id,
        title: nextTitle,
        updatedAt: nextUpdatedAt,
        wordCount,
      });
      pendingEmbedIdsRef.current.add(saved.id);
      if (!dirtyRef.current) {
        scheduleEmbedRef.current();
      }
      saveRefusedRef.current = false;
      // The entry saved, so what these said is no longer true.
      clearSaveToasts();
    } catch (error) {
      dirtyRef.current = true;
      saveRefusedRef.current = true;
      // One id, so a save that fails again replaces the toast.
      toast.error(saveFailureMessage(error), { id: entryNotSavedToast });
    }
  }, [applySaved]);

  useEffect(() => {
    persistRef.current = persist;
  }, [persist]);

  const clearEmbedTimer = useCallback(() => {
    if (embedTimerRef.current !== null) {
      window.clearTimeout(embedTimerRef.current);
      embedTimerRef.current = null;
    }
  }, []);

  const clearStaleEmbeddingRetry = useCallback(() => {
    if (staleEmbeddingRetryTimerRef.current !== null) {
      window.clearTimeout(staleEmbeddingRetryTimerRef.current);
      staleEmbeddingRetryTimerRef.current = null;
    }
  }, []);

  const scheduleStaleEmbeddingRetry = useCallback(() => {
    if (!mountedRef.current || staleEmbeddingRetryTimerRef.current !== null) {
      return;
    }
    staleEmbeddingRetryTimerRef.current = window.setTimeout(() => {
      staleEmbeddingRetryTimerRef.current = null;
      staleEmbeddingPassRef.current().catch(() => undefined);
    }, staleEmbeddingRetryMs);
  }, []);

  useEffect(() => () => clearStaleEmbeddingRetry(), [clearStaleEmbeddingRetry]);

  const embedEntry = useCallback(
    async (id: number) => {
      if (!(mountedRef.current && pendingEmbedIdsRef.current.has(id))) {
        return;
      }
      pendingEmbedIdsRef.current.delete(id);
      try {
        const status = await getOllamaStatus();
        if (!(status.running && status.modelPulled)) {
          scheduleStaleEmbeddingRetry();
          return;
        }
        await generateEmbeddings(id);
      } catch {
        scheduleStaleEmbeddingRetry();
      }
    },
    [scheduleStaleEmbeddingRetry]
  );

  // Chat indexing has its own queue, which waits for the entries and never
  // holds them up. Its waiting set keeps a retry from queueing a chat twice.
  const [chatIndexQueue] = useState(() =>
    createChatIndexQueue({
      generate: generateChatEmbeddings,
      onOllamaDown: scheduleStaleEmbeddingRetry,
    })
  );

  // A summary whose vector was made the old way is embedded again from the
  // text Sage stores, with no summary model. That has its own queue too, so
  // it never holds up the entries or the Delete embeddings dialog.
  const [summaryEmbedQueue] = useState(() =>
    createSummaryEmbedQueue({
      embed: generateSummaryEmbedding,
      onOllamaDown: scheduleStaleEmbeddingRetry,
    })
  );

  // Dream's lines lose their vectors when the embedding model changes. Each
  // gets a new one from its wording, on a queue of its own like the summaries.
  const [lineEmbedQueue] = useState(() =>
    createSummaryEmbedQueue({
      embed: generateLineEmbedding,
      onOllamaDown: scheduleStaleEmbeddingRetry,
    })
  );

  // Converting a chat saved before eve 1.0 renumbers its events and deletes
  // its message index, so the chat search can't find it until it is indexed
  // again. Queue it now rather than at the next launch.
  useEffect(
    () =>
      onChatConverted((id) => {
        chatIndexQueue.add([id], embedChainRef.current).catch(() => undefined);
      }),
    [chatIndexQueue]
  );

  const enqueueEmbed = useCallback((id: number) => {
    if (!pendingEmbedIdsRef.current.has(id)) {
      return;
    }
    embedChainRef.current = embedChainRef.current
      .then(() => embedEntryRef.current(id))
      .catch(() => undefined);
  }, []);

  const embedStaleEntries = useCallback(async (): Promise<boolean> => {
    if (!hasNativeBridge()) {
      scheduleStaleEmbeddingRetry();
      return false;
    }
    let pending: PendingEmbeddings;
    try {
      pending = await listPendingEmbeddings();
    } catch {
      scheduleStaleEmbeddingRetry();
      return false;
    }
    if (
      pending.entryIds.length === 0 &&
      pending.chatIds.length === 0 &&
      pending.summaryIds.length === 0 &&
      pending.lineIds.length === 0
    ) {
      clearStaleEmbeddingRetry();
      return true;
    }
    try {
      const status = await getOllamaStatus();
      if (!(status.running && status.modelPulled)) {
        scheduleStaleEmbeddingRetry();
        return false;
      }
    } catch {
      scheduleStaleEmbeddingRetry();
      return false;
    }
    clearStaleEmbeddingRetry();
    for (const id of pending.entryIds) {
      pendingEmbedIdsRef.current.add(id);
      enqueueEmbed(id);
    }
    // Chats whose messages the chat search can't see yet, such as one saved
    // while Ollama was down, start once the entries are done. The pass does
    // not wait for them, so its answer is about the entries alone.
    const entriesDone = embedChainRef.current;
    chatIndexQueue.add(pending.chatIds, entriesDone);
    // Summaries with an old vector go the same way, on their own queue.
    summaryEmbedQueue.add(pending.summaryIds, entriesDone);
    lineEmbedQueue.add(pending.lineIds, entriesDone);
    await entriesDone;
    return staleEmbeddingRetryTimerRef.current === null;
  }, [
    chatIndexQueue,
    clearStaleEmbeddingRetry,
    enqueueEmbed,
    lineEmbedQueue,
    scheduleStaleEmbeddingRetry,
    summaryEmbedQueue,
  ]);

  const scheduleEmbed = useCallback(() => {
    clearEmbedTimer();
    embedTimerRef.current = window.setTimeout(() => {
      embedTimerRef.current = null;
      const id = idRef.current;
      if (id !== null) {
        enqueueEmbed(id);
      }
    }, embedDelayMs);
  }, [clearEmbedTimer, enqueueEmbed]);

  useEffect(() => {
    embedEntryRef.current = embedEntry;
  }, [embedEntry]);

  useEffect(() => {
    enqueueEmbedRef.current = enqueueEmbed;
  }, [enqueueEmbed]);

  useEffect(() => {
    scheduleEmbedRef.current = scheduleEmbed;
  }, [scheduleEmbed]);

  useEffect(() => {
    staleEmbeddingPassRef.current = embedStaleEntries;
  }, [embedStaleEntries]);

  const scheduleSave = useCallback(() => {
    if (isDataWipePaused(dataWipePausedRef)) {
      return;
    }
    dirtyRef.current = true;
    clearEmbedTimer();
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      persistChainRef.current = persistChainRef.current.then(() =>
        persistRef.current()
      );
    }, autosaveMs);
  }, [clearEmbedTimer]);

  // Saves the open entry now, without waiting out the autosave timer.
  const saveNow = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    persistChainRef.current = persistChainRef.current.then(() =>
      persistRef.current()
    );
    await persistChainRef.current;
  }, []);

  const flush = useCallback(async () => {
    clearEmbedTimer();
    await saveNow();
    clearEmbedTimer();
    const id = idRef.current;
    if (id !== null) {
      enqueueEmbed(id);
    }
    // A failed save leaves the entry dirty.
    return !dirtyRef.current;
  }, [clearEmbedTimer, enqueueEmbed, saveNow]);

  const registerEditor = useCallback((adapter: EditorAdapter | null) => {
    adapterRef.current = adapter;
    editorEntryIdRef.current = undefined;
    if (adapter === null) {
      loadedKeyRef.current = null;
      setEditorReady(false);
      return;
    }
    loadedKeyRef.current = null;
    setEditorReady(true);
    setEditorGeneration((current) => current + 1);
  }, []);

  const registerBeforeLeave = useCallback((leave: () => boolean) => {
    beforeLeaveRef.current = leave;
    return () => {
      if (beforeLeaveRef.current === leave) {
        beforeLeaveRef.current = null;
      }
    };
  }, []);

  // Called first in every way out of the open entry, before its save, so words
  // it adds on the way out are saved with the rest. True when it did something.
  const leaveEntry = useCallback(
    (): boolean => beforeLeaveRef.current?.() ?? false,
    []
  );

  // Sage locks or quits next. After a lock, by the time this provider unmounts
  // the editor is gone and the core refuses the save. A quit ends the page with
  // no unmount and no `pagehide`. The entry is not embedded before the lock or
  // the quit. After the next unlock or launch, `embedStaleEntries` finds it.
  useEffect(
    () =>
      registerBeforeLock(async () => {
        leaveEntry();
        await saveNow();
      }),
    [leaveEntry, saveNow]
  );

  const changeTitle = useCallback(
    (nextTitle: string) => {
      setTitle(nextTitle);
      scheduleSave();
    },
    [scheduleSave]
  );

  useEffect(() => {
    const adapter = adapterRef.current;
    if (!(editorReady && adapter?.isReady())) {
      return;
    }

    const key =
      selection.kind === "id"
        ? `${editorGeneration}:${selection.id}`
        : `${editorGeneration}:draft`;
    if (loadedKeyRef.current === key) {
      return;
    }
    // A draft's first save selects its new id. The editor already shows that
    // entry, and reloading it would drop the caret and any newer typing.
    const draftJustSaved =
      selection.kind === "id" &&
      selection.id === idRef.current &&
      loadedKeyRef.current === `${editorGeneration}:draft`;
    loadedKeyRef.current = key;
    if (draftJustSaved) {
      return;
    }

    dirtyRef.current = false;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (selection.kind === "draft") {
      idRef.current = null;
      setTitle("");
      setDate(todayDate());
      setUpdatedAt("");
      setEntryLoading(false);
      adapter.resetDraft();
      editorEntryIdRef.current = null;
      return;
    }

    loadGenRef.current += 1;
    const gen = loadGenRef.current;
    setEntryLoading(true);
    idRef.current = selection.id;
    const { id } = selection;
    getEntry(id)
      .then((entry) => {
        if (gen !== loadGenRef.current) {
          return;
        }
        const { current } = adapterRef;
        if (!current?.isReady()) {
          return;
        }
        idRef.current = entry.id;
        setTitle(entry.title);
        setDate(entry.date);
        setUpdatedAt(entry.updatedAt);
        current.loadDoc(entry);
        editorEntryIdRef.current = entry.id;
        setEntryLoading(false);
      })
      .catch((error: unknown) => {
        if (gen !== loadGenRef.current) {
          return;
        }
        setEntryLoading(false);
        toast.error(
          error instanceof Error ? error.message : "Could not open this entry."
        );
      });
  }, [editorGeneration, editorReady, selection]);

  useEffect(() => {
    const flushNow = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (embedTimerRef.current !== null) {
        window.clearTimeout(embedTimerRef.current);
        embedTimerRef.current = null;
      }
      persistChainRef.current = persistChainRef.current
        .then(() => persistRef.current())
        .then(() => {
          if (embedTimerRef.current !== null) {
            window.clearTimeout(embedTimerRef.current);
            embedTimerRef.current = null;
          }
          const id = idRef.current;
          if (id !== null) {
            enqueueEmbedRef.current(id);
          }
        });
    };
    const onPageHide = () => {
      flushNow();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      flushNow();
    };
  }, []);

  const loadEntries = useCallback(async () => {
    const ready = (await waitForNativeBridge()) && hasNativeBridge();
    if (!ready) {
      setLoadingList(false);
      toast.error("Sage needs the desktop app to read your journal.");
      return;
    }
    setLoadingList(true);
    try {
      const next = await listEntries();
      setEntries(next);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Could not load journal entries."
      );
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    // A delete that was waiting when the app locked or quit runs before the
    // list loads.
    restore("entry", commitEntryDelete);
    commitAll("entry")
      .then(() => loadEntries())
      .then(() => embedStaleEntries())
      .catch(() => {
        // loadEntries already toasts its own errors.
      });
  }, [embedStaleEntries, loadEntries]);

  const beginDataWipe = useCallback(async () => {
    // Deletes that are still waiting finish first, so none comes back after.
    await commitAll();
    dataWipePausedRef.current = true;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    await persistChainRef.current.catch(() => undefined);
    if (activeImportsRef.current > 0) {
      await new Promise<void>((resolve) => {
        importIdleWaitersRef.current.push(resolve);
      });
    }
  }, []);

  const endDataWipe = useCallback(() => {
    dataWipePausedRef.current = false;
  }, []);

  const refreshAfterDataWipe = useCallback(async () => {
    // Ids can start over after a wipe, so a delete left waiting could hit a
    // new row. Forget any that remain.
    discardAll();
    await loadEntries();
    if (selectionRef.current.kind !== "id") {
      return;
    }
    loadGenRef.current += 1;
    dirtyRef.current = false;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    clearEmbedTimer();
    pendingEmbedIdsRef.current.clear();
    idRef.current = null;
    adapterRef.current?.resetDraft();
    editorEntryIdRef.current = null;
    setSelection(draftSelection);
    setEntryLoading(false);
    setTitle("");
    setDate(todayDate());
    setUpdatedAt("");
  }, [clearEmbedTimer, loadEntries]);

  // Every way out of the open entry comes through here, but for deleting it.
  // `go` shows the other screen or entry, and runs only once the open entry has
  // no text left to lose. False when `go` did not run.
  const leaveFor = useCallback(
    async (go: () => Promise<void> | void): Promise<boolean> => {
      leaveCountRef.current += 1;
      const count = leaveCountRef.current;
      leaveEntry();
      const result = await leaveOnceSaved(
        {
          canSave: () =>
            !isDataWipePaused(dataWipePausedRef) &&
            adapterRef.current?.isReady() === true,
          isBlankNew: () =>
            idRef.current === null &&
            titleRef.current.trim().length === 0 &&
            adapterRef.current?.isBlank() === true,
          isNewest: () => count === leaveCountRef.current,
          save: flush,
          wasRefused: () => saveRefusedRef.current,
        },
        go
      );
      if (result === "kept") {
        toast.error(entryKeptOpen, { id: entryKeptOpenToast });
      } else if (result === "went") {
        clearSaveToasts();
      }
      return result === "went";
    },
    [flush, leaveEntry]
  );

  const showChat = useCallback(async () => {
    // Every way into Chat comes through here, so the load starts with the
    // save. Chat then opens at once instead of behind a spinner.
    const layoutReady = preloadChatLayout();
    return await leaveFor(async () => {
      await layoutReady;
      setSection("chat");
      setSettingsOpen(false);
    });
  }, [leaveFor, setSettingsOpen]);

  // Reads the list through refs, so a save that changes the list does not
  // change this function or the actions that hold it.
  const showJournal = useCallback(async () => {
    setSection("journal");
    setSettingsOpen(false);
    if (entriesRef.current.length === 0 && !loadingListRef.current) {
      await loadEntries();
    }
  }, [loadEntries, setSettingsOpen]);

  const showMemories = useCallback(async () => {
    if (!memoryEnabled) {
      return false;
    }
    return await leaveFor(() => {
      setSection("memories");
      setSettingsOpen(false);
    });
  }, [leaveFor, memoryEnabled, setSettingsOpen]);

  // The Chat tab goes back to the screen last open in it.
  const showChatTab = useCallback(async () => {
    if (
      chatTabSection(chatTabSectionRef.current, memoryEnabled) === "memories"
    ) {
      return await showMemories();
    }
    return await showChat();
  }, [memoryEnabled, showChat, showMemories]);

  // The screen stays as it is under the dialog. Its entry saves first, so
  // an export or a data change in Settings sees what was typed.
  const showSettings = useCallback(async () => {
    await flush();
    setSettingsOpen(true);
  }, [flush, setSettingsOpen]);

  const select = useCallback(
    async (id: number) => {
      // A row that is waiting out its undo window cannot be opened. Go to
      // the Journal instead, so a link to it does not leave the screen behind.
      if (isHidden("entry", id)) {
        setSection("journal");
        setSettingsOpen(false);
        return true;
      }
      const { current } = selectionRef;
      if (current.kind === "id" && current.id === id) {
        setSection("journal");
        setSettingsOpen(false);
        return true;
      }
      return await leaveFor(() => {
        setSection("journal");
        setSettingsOpen(false);
        setSelection({ id, kind: "id" });
        setEntryLoading(true);
      });
    },
    [leaveFor, setSettingsOpen]
  );

  const startDraft = useCallback(
    async () =>
      await leaveFor(() => {
        setSection("journal");
        setSettingsOpen(false);
        setSelection({ kind: "draft" });
        setEntryLoading(false);
      }),
    [leaveFor, setSettingsOpen]
  );

  // The open entry is gone from the editor, and nothing of it saves again.
  // Journal shows a new entry in its place.
  const closeOpenEntry = useCallback(() => {
    leaveEntry();
    dirtyRef.current = false;
    clearEmbedTimer();
    setSelection(draftSelection);
  }, [clearEmbedTimer, leaveEntry]);

  // Hide the entry now and delete it when the undo toast closes.
  const startDelete = useCallback(
    (id: number) => {
      const selected = selectionRef.current;
      const wasOpen =
        idRef.current === id || (selected.kind === "id" && selected.id === id);
      const rowTitle = wasOpen
        ? titleRef.current
        : (entriesRef.current.find((entry) => entry.id === id)?.title ?? "");
      if (wasOpen) {
        closeOpenEntry();
      }
      // Undo puts a queued embedding back, so the entry is not left stale.
      const hadEmbedQueued = pendingEmbedIdsRef.current.delete(id);
      deleteWithUndo({
        commit: () => commitEntryDelete(id),
        id,
        kind: "entry",
        message: `“${toastTitle(rowTitle, "Untitled")}” deleted.`,
        onUndo: () => {
          if (hadEmbedQueued) {
            enqueueEmbed(id);
          }
          if (wasOpen) {
            select(id).catch(() => undefined);
          }
        },
      });
    },
    [closeOpenEntry, enqueueEmbed, select]
  );

  // From the list. An open entry saves first, so Undo brings back its latest
  // text. If that save fails, nothing is deleted.
  const deleteEntryById = useCallback(
    (id: number) => {
      if (idRef.current === id) {
        leaveEntry();
      }
      const ready = idRef.current === id ? flush() : Promise.resolve(true);
      ready
        .then((saved) => {
          if (saved) {
            startDelete(id);
          } else {
            toast.error("This entry did not save, so it was not deleted.");
          }
        })
        .catch(() => undefined);
    },
    [flush, leaveEntry, startDelete]
  );

  // From the editor menu. A draft that never saved has nothing to undo, so it
  // just closes. If saving what you typed fails, nothing is deleted.
  const deleteOpenEntry = useCallback(() => {
    leaveEntry();
    flush()
      .then((saved) => {
        if (!saved) {
          toast.error("This entry did not save, so it was not deleted.");
          return;
        }
        const id = idRef.current;
        if (id === null) {
          closeOpenEntry();
          return;
        }
        startDelete(id);
      })
      .catch(() => undefined);
  }, [closeOpenEntry, flush, leaveEntry, startDelete]);

  const embedImportedEntries = useCallback(
    async (
      ids: number[],
      onEmbedProgress?: (done: number, total: number) => void
    ) => {
      try {
        const status = await getOllamaStatus();
        if (!(status.running && status.modelPulled)) {
          return;
        }
      } catch {
        return;
      }
      onEmbedProgress?.(0, ids.length);
      for (const [index, id] of ids.entries()) {
        try {
          // biome-ignore lint/performance/noAwaitInLoops: embeddings must finish one entry before the next so the dialog can show progress
          await generateEmbeddings(id);
        } catch {
          // Keep going so a single failure does not stop the rest.
        }
        onEmbedProgress?.(index + 1, ids.length);
      }
    },
    []
  );

  const importEntries = useCallback(
    async (
      incoming: ParsedImport[],
      onEmbedProgress?: (done: number, total: number) => void
    ) => {
      if (isDataWipePaused(dataWipePausedRef)) {
        throw new Error("Sage is deleting data. Try the import again.");
      }
      activeImportsRef.current += 1;
      try {
        await flush();
        const ids = await saveImportedEntries(
          incoming,
          () => dataWipePausedRef.current,
          loadEntries
        );
        if (ids.length > 0) {
          await loadEntries();
          await embedImportedEntries(ids, onEmbedProgress);
        }
        return ids.length;
      } finally {
        activeImportsRef.current -= 1;
        if (activeImportsRef.current === 0) {
          for (const resolve of importIdleWaitersRef.current.splice(0)) {
            resolve();
          }
        }
      }
    },
    [embedImportedEntries, flush, loadEntries]
  );

  const journalActions = useMemo<JournalActions>(
    () => ({
      beginDataWipe,
      deleteEntry: deleteEntryById,
      endDataWipe,
      importEntries,
      refreshAfterDataWipe,
      runStaleEmbeddingPass: embedStaleEntries,
      select,
      showChat,
      showChatTab,
      showJournal,
      showMemories,
      showSettings,
      startDraft,
    }),
    [
      beginDataWipe,
      deleteEntryById,
      embedStaleEntries,
      endDataWipe,
      importEntries,
      refreshAfterDataWipe,
      select,
      showChat,
      showChatTab,
      showJournal,
      showMemories,
      showSettings,
      startDraft,
    ]
  );

  const entryActions = useMemo<EntryActions>(
    () => ({
      changeTitle,
      deleteOpenEntry,
      flush,
      registerBeforeLeave,
      registerEditor,
      scheduleSave,
    }),
    [
      changeTitle,
      deleteOpenEntry,
      flush,
      registerBeforeLeave,
      registerEditor,
      scheduleSave,
    ]
  );

  const view = useMemo<JournalViewState>(
    () => ({
      section,
      selectedId: selection.kind === "id" ? selection.id : null,
      selection,
    }),
    [section, selection]
  );

  const entriesState = useMemo<JournalEntriesState>(
    () => ({ entries: visibleEntries, loadingList }),
    [loadingList, visibleEntries]
  );

  const entryValue = useMemo<EntryContextValue>(
    () => ({
      actions: entryActions,
      meta: emptyMeta,
      state: {
        date,
        loading: entryLoading,
        title,
        updatedAt,
      },
    }),
    [date, entryActions, entryLoading, title, updatedAt]
  );

  return (
    <JournalStateProvider
      actions={journalActions}
      entries={entriesState}
      entry={entryValue}
      view={view}
    >
      {children}
    </JournalStateProvider>
  );
}
