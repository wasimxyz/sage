import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

import {
  deleteTopic,
  getTopic,
  hasNativeBridge,
  listTopics,
  type MemorySearchHit,
  mergeTopics,
  onDreamFinished,
  saveTopic,
  type TopicDetail,
  type TopicSaveInput,
  type TopicSummary,
  waitForNativeBridge,
} from "@/bridge";
import { useJournalView } from "@/components/journal-context";
import { useMemoryFeature } from "@/components/memory-feature-provider";
import { hashMatches, type MemoriesTab, replaceRoute } from "@/lib/route";
import { isTopicMissing, topicErrorMessage } from "@/lib/topic-errors";

const emptyMeta = {};
const emptyTopics: TopicSummary[] = [];
const busyMessage = "Wait for the last change to finish.";

interface MemoriesState {
  /** A save, merge, or delete is running. Controls wait for it. */
  busy: boolean;
  /** The open page, when it is the one on show. About you is id 0. */
  detail: TopicDetail | null;
  /** The open page could not be read. */
  detailFailed: boolean;
  /** The first read of the list is still running. */
  loading: boolean;
  tab: MemoriesTab;
  /** The topic whose pane is open on the Topics tab. */
  topicId: number | null;
  topics: TopicSummary[];
  /** The list stopped short because the answer would not fit. */
  truncated: boolean;
  /** A note, line, or form holds text that is not saved. */
  unsaved: boolean;
}

interface MemoriesActions {
  closeTopic: () => void;
  /** Merges `from` into `into`, then reads both again. */
  merge: (into: number, from: number) => Promise<void>;
  openSearchHit: (hit: MemorySearchHit) => void;
  openTopic: (id: number) => void;
  refresh: () => Promise<void>;
  /** Hides a Dream topic or deletes yours. Answers true when it was deleted. */
  remove: (id: number) => Promise<boolean>;
  reportUnsaved: (key: string, unsaved: boolean) => void;
  retryDetail: () => void;
  /** One write for every change in `input`. Answers the topic's id. */
  save: (input: TopicSaveInput) => Promise<number>;
  setTab: (tab: MemoriesTab) => void;
  /** Applies a Memories route: a tab, and a topic on the Topics tab. */
  show: (tab: MemoriesTab, topicId: number | null) => void;
}

interface MemoriesContextValue {
  actions: MemoriesActions;
  meta: Record<string, never>;
  state: MemoriesState;
}

const MemoriesContext = createContext<MemoriesContextValue | null>(null);

export function useMemories(): MemoriesContextValue {
  const value = use(MemoriesContext);
  if (!value) {
    throw new Error("MemoriesProvider is missing.");
  }
  return value;
}

/**
 * Tells Memories that `unsaved` text is waiting in a field, under `key`, so
 * ⌘N does not leave the screen and drop it. It clears when the field goes.
 */
export function useReportUnsaved(key: string, unsaved: boolean) {
  const {
    actions: { reportUnsaved },
  } = useMemories();
  useEffect(() => {
    reportUnsaved(key, unsaved);
    return () => {
      reportUnsaved(key, false);
    };
  }, [key, reportUnsaved, unsaved]);
}

/** The page id the tab shows: About you, or the open topic. */
function viewIdFor(tab: MemoriesTab, topicId: number | null): number | null {
  return tab === "about" ? 0 : topicId;
}

export function MemoriesProvider({ children }: { children: ReactNode }) {
  const { memoryEnabled, ready: featureReady } = useMemoryFeature();
  const { section } = useJournalView();
  // Nothing outside the Memories screen reads this data, so it loads while
  // the screen is open and not before.
  const active = section === "memories" && featureReady && memoryEnabled;
  const [tab, setTab] = useState<MemoriesTab>("about");
  const [topicId, setTopicId] = useState<number | null>(null);
  const [topics, setTopics] = useState(emptyTopics);
  const [truncated, setTruncated] = useState(false);
  const [listLoaded, setListLoaded] = useState(false);
  const [detail, setDetail] = useState<TopicDetail | null>(null);
  const [failedId, setFailedId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [unsaved, setUnsaved] = useState(false);

  const viewId = viewIdFor(tab, topicId);
  const viewIdRef = useRef(viewId);
  viewIdRef.current = viewId;
  const activeRef = useRef<boolean>(active);
  activeRef.current = active;
  const listGenRef = useRef(0);
  const detailGenRef = useRef(0);
  const busyRef = useRef<boolean>(false);
  const unsavedKeysRef = useRef(new Set<string>());

  const loadList = useCallback(async () => {
    const gen = listGenRef.current + 1;
    listGenRef.current = gen;
    try {
      if (!((await waitForNativeBridge()) && hasNativeBridge())) {
        toast.error("Sage needs the desktop app to read Memories.");
        return;
      }
      const next = await listTopics();
      if (gen !== listGenRef.current) {
        return;
      }
      setTopics(next.topics);
      setTruncated(next.truncated);
    } catch (caught) {
      if (gen === listGenRef.current) {
        toast.error(topicErrorMessage(caught, "Could not load Memories."));
      }
    } finally {
      if (gen === listGenRef.current) {
        setListLoaded(true);
      }
    }
  }, []);

  const closeMissingTopic = useCallback((id: number) => {
    // The topic is gone, for example a Dream topic no source names any more.
    // Its pane closes. A stale address is replaced, so Back does not return
    // to it.
    if (viewIdRef.current !== id) {
      return;
    }
    if (hashMatches({ section: "memories", tab: "topics", topicId: id })) {
      replaceRoute({ section: "memories", tab: "topics", topicId: null });
    }
    setTopicId(null);
  }, []);

  const loadDetail = useCallback(
    async (id: number | null) => {
      const gen = detailGenRef.current + 1;
      detailGenRef.current = gen;
      if (id === null) {
        return;
      }
      try {
        if (!((await waitForNativeBridge()) && hasNativeBridge())) {
          return;
        }
        const next = await getTopic(id);
        if (gen !== detailGenRef.current) {
          return;
        }
        setDetail(next);
        setFailedId(null);
      } catch (caught) {
        if (gen !== detailGenRef.current) {
          return;
        }
        if (id !== 0 && isTopicMissing(caught)) {
          closeMissingTopic(id);
          return;
        }
        setFailedId(id);
        toast.error(topicErrorMessage(caught, "Could not load this topic."));
      }
    },
    [closeMissingTopic]
  );

  // Reads the list and the open page again. Off the Memories screen, and in a
  // build with memory off, it does nothing: the screen reads when it opens.
  const reload = useCallback(async () => {
    if (!activeRef.current) {
      return;
    }
    await Promise.all([loadList(), loadDetail(viewIdRef.current)]);
  }, [loadDetail, loadList]);

  useEffect(() => {
    if (active) {
      loadList().catch(() => undefined);
    }
  }, [active, loadList]);

  useEffect(() => {
    if (active) {
      loadDetail(viewId).catch(() => undefined);
    }
  }, [active, loadDetail, viewId]);

  useEffect(() => {
    if (!active) {
      return;
    }
    return onDreamFinished(() => {
      reload().catch(() => undefined);
    });
  }, [active, reload]);

  const exclusive = useCallback(async <T,>(work: () => Promise<T>) => {
    if (busyRef.current) {
      throw new Error(busyMessage);
    }
    busyRef.current = true;
    setBusy(true);
    try {
      return await work();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  const save = useCallback(
    (input: TopicSaveInput) =>
      exclusive(async () => {
        const id = await saveTopic(input);
        await reload();
        return id;
      }),
    [exclusive, reload]
  );

  const merge = useCallback(
    (into: number, from: number) =>
      exclusive(async () => {
        await mergeTopics(into, from);
        await reload();
      }),
    [exclusive, reload]
  );

  const remove = useCallback(
    (id: number) =>
      exclusive(async () => {
        const { deleted } = await deleteTopic(id);
        // The pane closes first, so nothing reads the topic that just went.
        setTopicId((current) => (current === id ? null : current));
        await loadList();
        return deleted;
      }),
    [exclusive, loadList]
  );

  const selectTab = useCallback((next: MemoriesTab) => {
    setTab(next);
    setTopicId(null);
  }, []);

  const show = useCallback((next: MemoriesTab, nextTopicId: number | null) => {
    setTab(next);
    setTopicId(next === "topics" ? nextTopicId : null);
  }, []);

  const openTopic = useCallback((id: number) => {
    setTab("topics");
    setTopicId(id);
  }, []);

  const closeTopic = useCallback(() => {
    setTopicId(null);
  }, []);

  const openSearchHit = useCallback((hit: MemorySearchHit) => {
    // Facts and Events have no screen of their own now. A fact or profile
    // hit lands on About you and an event hit on Topics.
    setTab(hit.kind === "event" ? "topics" : "about");
    setTopicId(null);
  }, []);

  const retryDetail = useCallback(() => {
    setFailedId(null);
    loadDetail(viewIdRef.current).catch(() => undefined);
  }, [loadDetail]);

  const reportUnsaved = useCallback((key: string, isUnsaved: boolean) => {
    const keys = unsavedKeysRef.current;
    if (isUnsaved) {
      keys.add(key);
    } else {
      keys.delete(key);
    }
    setUnsaved(keys.size > 0);
  }, []);

  const state = useMemo<MemoriesState>(
    () => ({
      busy,
      detail: detail !== null && detail.id === viewId ? detail : null,
      detailFailed: failedId !== null && failedId === viewId,
      loading: !listLoaded,
      tab,
      topicId,
      topics,
      truncated,
      unsaved,
    }),
    [
      busy,
      detail,
      failedId,
      listLoaded,
      tab,
      topicId,
      topics,
      truncated,
      unsaved,
      viewId,
    ]
  );

  const actions = useMemo<MemoriesActions>(
    () => ({
      closeTopic,
      merge,
      openSearchHit,
      openTopic,
      refresh: reload,
      remove,
      reportUnsaved,
      retryDetail,
      save,
      setTab: selectTab,
      show,
    }),
    [
      closeTopic,
      merge,
      openSearchHit,
      openTopic,
      reload,
      remove,
      reportUnsaved,
      retryDetail,
      save,
      selectTab,
      show,
    ]
  );

  const value = useMemo<MemoriesContextValue>(
    () => ({ actions, meta: emptyMeta, state }),
    [actions, state]
  );

  return <MemoriesContext value={value}>{children}</MemoriesContext>;
}
