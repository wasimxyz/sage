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
  type ChatAgentStatusKind,
  type ChatConversation,
  type ChatConversationMeta,
  chatDelete,
  chatList,
  chatRename,
  chatSavePrefs,
  getChatAgent,
  isMissingRowError,
  onDreamFinished,
} from "@/bridge";
import { useModelSettings } from "@/components/model-settings-provider";
import { useOllama } from "@/components/ollama-provider";
import { useHiddenIds } from "@/hooks/use-hidden-ids";
import { startStoredChatsPass } from "@/lib/chat/convert-stored-chats";
import {
  type AgentHealth,
  agentDownMessage,
  agentHealthDecision,
  eveHealthPollMs,
  eveHealthTimeoutMs,
  eveHealthUrl,
  eveStartupPollMs,
  isEveHealthOk,
  sameAgentHealth,
  shouldAskHealth,
} from "@/lib/chat/eve-host";
import {
  type ChatLoadPromise,
  emptyChatLoad,
  loadConversation,
  readyChatLoad,
} from "@/lib/chat/load-conversation";
import {
  type ChatModelPrefs,
  normalizeChatModelId,
  normalizeContextLength,
  prefsFromConversation,
} from "@/lib/chat/model-prefs";
import type { ModelsLoad } from "@/lib/chat/models-load";
import { keepsOpenPane } from "@/lib/chat/open-chat";
import { createPaneHold } from "@/lib/chat/pane-hold";
import { deleteFailure } from "@/lib/delete-errors";
import { handlerErrorMessage } from "@/lib/handler-errors";
import { chatDefaults, fallbackChatModel } from "@/lib/model-settings";
import type { OllamaStartLoad } from "@/lib/ollama-start";
import {
  type CommitResult,
  commitAll,
  isHidden,
  onCommitted,
  restore,
} from "@/lib/pending-deletes";
import { deleteWithUndo, toastTitle } from "@/lib/undoable-delete";
import { documentPollHost, startVisiblePoll } from "@/lib/visible-poll";

const emptyMeta = {};

/**
 * A message to scroll to when a chat opens, such as for a search hit. Each
 * request is its own object, so asking for the same message again scrolls
 * again.
 */
export interface ChatFocus {
  seq: number;
  /**
   * Some of the message's text, as the search showed it. A chat converted
   * since the search has new event numbers, so Chat looks for the text when
   * the message at `seq` does not hold it.
   */
  text?: string;
}

export type ChatSelection =
  | { kind: "new"; load: ChatLoadPromise }
  | { focus?: ChatFocus; id: number; kind: "saved"; load: ChatLoadPromise };

interface ChatState {
  agent: AgentHealth;
  contextLength: number;
  contextLengthLocked: boolean;
  conversations: ChatConversationMeta[];
  /**
   * What a new chat starts with: the Settings › Agent defaults, with Sage's
   * pick for any left unset. A saved chat that never stored a choice falls
   * back to it too.
   */
  defaultPrefs: ChatModelPrefs;
  error: string | null;
  /** True when the last read of the chat list failed. */
  listFailed: boolean;
  /** True once the chat list has loaded, so the list can show rows, not a gap. */
  listLoaded: boolean;
  models: ModelsLoad;
  ollamaStart: OllamaStartLoad;
  paneKey: number;
  selectedModel: string;
  selection: ChatSelection;
  thinkingEnabled: boolean;
}

interface ChatActions {
  applyConversationPrefs: (conversation: ChatConversation) => void;
  clearError: () => void;
  /** Hide a chat now and delete it when the undo toast closes. */
  deleteConversation: (id: number) => void;
  /**
   * Keeps the open chat in the pane until `kept` settles, for 2 seconds at
   * most. `newChat` and `openConversation` wait for it, so a message that is
   * on its way is not cut off. They do nothing if the message was not kept.
   * See `lib/chat/pane-hold.ts`.
   */
  holdPane: (kept: Promise<boolean>) => void;
  lockContextLength: () => void;
  /** Back to an empty chat. Waits for `holdPane`. */
  newChat: () => void;
  /** Waits for `holdPane`. */
  openConversation: (id: number, focus?: ChatFocus) => void;
  recordCreated: (id: number, title: string) => void;
  refreshList: () => Promise<void>;
  renameConversation: (id: number, title: string) => Promise<void>;
  selectModel: (model: string) => void;
  setContextLength: (value: number) => void;
  setThinkingEnabled: (enabled: boolean) => void;
  showError: (message: string) => void;
  startOllama: () => Promise<void>;
}

interface ChatContextValue {
  actions: ChatActions;
  meta: Record<string, never>;
  state: ChatState;
}

const ChatContext = createContext<ChatContextValue | null>(null);

/**
 * `openConversation` alone. It never changes while the provider lives, and
 * the rest of the chat does, with every refresh of the chat list. A row that
 * only opens a chat reads this one, so it does not render each time.
 */
const OpenConversationContext = createContext<
  ChatActions["openConversation"] | null
>(null);

/** The real delete for one chat. The pending-delete store also runs it after a relaunch. */
async function commitChatDelete(id: number): Promise<CommitResult> {
  try {
    await chatDelete(id);
    return "done";
  } catch (caught) {
    const failure = deleteFailure(caught);
    if (failure === "locked") {
      return "retry";
    }
    if (failure === "missing") {
      return "done";
    }
    toast.error(handlerErrorMessage(caught) || "Could not delete this chat.");
    return "failed";
  }
}

async function packagedStartupState(): Promise<{
  downMessage: string;
  sidecar: ChatAgentStatusKind;
}> {
  try {
    const status = await getChatAgent();
    return {
      downMessage: agentDownMessage(status.message),
      sidecar: status.status,
    };
  } catch {
    return {
      downMessage: agentDownMessage(),
      sidecar: "down",
    };
  }
}

async function fetchEveReady(): Promise<boolean> {
  try {
    // The next check waits for this one, so an answer that never ends must not
    // stop the checks.
    const response = await fetch(eveHealthUrl(), {
      signal: AbortSignal.timeout(eveHealthTimeoutMs),
    });
    if (!response.ok) {
      return false;
    }
    return isEveHealthOk(await response.json());
  } catch {
    return false;
  }
}

export function useChat(): ChatContextValue {
  const value = use(ChatContext);
  if (!value) {
    throw new Error("ChatProvider is missing.");
  }
  return value;
}

export function useOpenConversation(): ChatActions["openConversation"] {
  const value = use(OpenConversationContext);
  if (!value) {
    throw new Error("ChatProvider is missing.");
  }
  return value;
}

export function isChatComposerLocked(state: {
  agent: ChatState["agent"];
  /** Chats from before eve 1.0 are still being converted. */
  converting?: boolean;
  dreaming?: boolean;
  models: ChatState["models"];
}): boolean {
  return (
    state.converting === true ||
    state.dreaming === true ||
    state.agent.kind === "down" ||
    state.models.kind === "down" ||
    state.models.kind === "empty"
  );
}

export function ChatProvider({ children }: { children: ReactNode }) {
  const [allConversations, setConversations] = useState<ChatConversationMeta[]>(
    []
  );
  // Chats waiting out their undo window stay out of the list. When a delete
  // finishes, the list drops its copy too.
  const hiddenChatIds = useHiddenIds("chat");
  const conversations = useMemo(
    () =>
      hiddenChatIds.size === 0
        ? allConversations
        : allConversations.filter((row) => !hiddenChatIds.has(row.id)),
    [allConversations, hiddenChatIds]
  );
  useEffect(
    () =>
      onCommitted((kind, id) => {
        if (kind === "chat") {
          setConversations((current) => current.filter((row) => row.id !== id));
        }
      }),
    []
  );
  const [selection, setSelection] = useState<ChatSelection>({
    kind: "new",
    load: emptyChatLoad,
  });
  // The chat in the pane, as the last change left it. Changes that waited for
  // a message run one right after the other, before React draws the first, so
  // each reads this and not `selection`. Every change goes through
  // `changeSelection`, which keeps the two the same.
  const selectionRef = useRef(selection);
  const changeSelection = useCallback(
    (change: (current: ChatSelection) => ChatSelection) => {
      const next = change(selectionRef.current);
      selectionRef.current = next;
      setSelection(next);
    },
    []
  );
  const [paneKey, setPaneKey] = useState(0);
  const [listLoaded, setListLoaded] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const {
    actions: { startOllama },
    state: { models, ollamaStart },
  } = useOllama();
  const {
    state: { settings: modelSettings },
  } = useModelSettings();
  // The Settings › Agent defaults, with Sage's pick for a model left unset
  // once local AI lists its models.
  const defaultPrefs = useMemo<ChatModelPrefs>(() => {
    const defaults = chatDefaults(modelSettings);
    if (defaults.model.length > 0 || models.kind !== "ready") {
      return defaults;
    }
    return { ...defaults, model: fallbackChatModel(models.names) };
  }, [modelSettings, models]);
  const defaultPrefsRef = useRef(defaultPrefs);
  const [prefs, setPrefs] = useState<ChatModelPrefs>(defaultPrefs);
  // Whether the open new chat has its own pick, which a later change of the
  // defaults leaves alone.
  const newChatPickedRef = useRef(false);
  const [contextLengthLocked, setContextLengthLocked] = useState(false);
  const [agent, setAgent] = useState<AgentHealth>({ kind: "checking" });
  const [error, setError] = useState<string | null>(null);

  const showError = useCallback((message: string) => {
    setError(message);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  // A pick changes only the open chat. New chats start from the Settings ›
  // Agent defaults.
  const updatePrefs = useCallback((patch: Partial<ChatModelPrefs>) => {
    if (selectionRef.current.kind === "new") {
      newChatPickedRef.current = true;
    }
    setPrefs((current) => ({
      ...current,
      ...patch,
      contextLength: normalizeContextLength(
        patch.contextLength ?? current.contextLength
      ),
      model: normalizeChatModelId(patch.model ?? current.model),
    }));
  }, []);

  const refreshList = useCallback(async () => {
    try {
      setConversations(await chatList());
      setListFailed(false);
    } catch (caught) {
      setListFailed(true);
      setError(
        caught instanceof Error ? caught.message : "Could not load chats."
      );
    }
    setListLoaded(true);
  }, []);

  useEffect(() => {
    // A delete that was waiting when the app locked or quit runs before the
    // list loads.
    restore("chat", commitChatDelete);
    // Chats saved before eve 1.0 are converted once, in the background. A
    // chat opened first is converted as it opens, and Chat takes no message
    // until the pass is done.
    startStoredChatsPass(
      commitAll("chat")
        .then(() => refreshList())
        .catch(() => undefined)
    ).catch(() => undefined);
  }, [refreshList]);

  useEffect(
    () =>
      onDreamFinished(() => {
        refreshList().catch(() => undefined);
      }),
    [refreshList]
  );

  // A hidden window skips the health check and runs one when it comes back.
  useEffect(() => {
    let cancelled = false;
    const startedAtMs = Date.now();
    let delayMs = eveStartupPollMs;

    const check = async () => {
      // A packaged build asks `chat.agent` first, on every poll: only that
      // status says whether Sage's own server is there to ask. In `make dev` the agent
      // starts on its own and health alone decides. Both reads swallow their
      // own errors.
      const startup = import.meta.env.DEV
        ? { downMessage: agentDownMessage(), sidecar: null }
        : await packagedStartupState();
      const healthOk = shouldAskHealth(startup.sidecar)
        ? await fetchEveReady()
        : false;
      if (cancelled) {
        return;
      }
      const decision = agentHealthDecision({
        downMessage: startup.downMessage,
        healthOk,
        nowMs: Date.now(),
        sidecar: startup.sidecar,
        startedAtMs,
      });
      setAgent((current) =>
        sameAgentHealth(current, decision) ? current : decision
      );
      delayMs =
        decision.kind === "checking" ? eveStartupPollMs : eveHealthPollMs;
    };

    const stop = startVisiblePoll({
      check,
      delayMs: () => delayMs,
      host: documentPollHost,
      leading: true,
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  // The defaults load after the first render, and Sage's own pick waits for
  // local AI to list its models. Each lands on a new chat that has no pick of
  // its own yet.
  useEffect(() => {
    defaultPrefsRef.current = defaultPrefs;
    if (selectionRef.current.kind !== "new" || newChatPickedRef.current) {
      return;
    }
    setPrefs(defaultPrefs);
  }, [defaultPrefs]);

  // A new chat picked before local AI listed its models may still have no
  // model. It gets Sage's pick once the list comes.
  const noModelChosen = prefs.model.length === 0;
  useEffect(() => {
    if (!noModelChosen || models.kind !== "ready") {
      return;
    }
    const { model } = defaultPrefsRef.current;
    setPrefs((current) =>
      current.model.length > 0 ? current : { ...current, model }
    );
  }, [models, noModelChosen]);

  const applyConversationPrefs = useCallback(
    (conversation: ChatConversation) => {
      setPrefs(prefsFromConversation(conversation, defaultPrefsRef.current));
      setContextLengthLocked(true);
    },
    []
  );

  const persistSavedPrefs = useCallback(
    (next: ChatModelPrefs) => {
      if (selection.kind !== "saved") {
        return;
      }
      chatSavePrefs({
        contextLength: next.contextLength,
        id: selection.id,
        model: normalizeChatModelId(next.model),
        thinking: next.thinking,
      }).catch((caught: unknown) => {
        if (isMissingRowError(caught)) {
          return;
        }
        setError(
          caught instanceof Error
            ? caught.message
            : "Could not save the model settings."
        );
      });
    },
    [selection]
  );

  const [paneHold] = useState(() => createPaneHold());
  const holdPane = useCallback(
    (kept: Promise<boolean>) => {
      paneHold.hold(kept);
    },
    [paneHold]
  );

  const showNewChat = useCallback(() => {
    setError(null);
    changeSelection(() => ({ kind: "new", load: emptyChatLoad }));
    newChatPickedRef.current = false;
    setPrefs(defaultPrefsRef.current);
    setContextLengthLocked(false);
    setPaneKey((current) => current + 1);
  }, [changeSelection]);

  // Back to an empty chat, from New chat or a wipe of every chat.
  const newChat = useCallback(() => {
    paneHold.after(showNewChat);
  }, [paneHold, showNewChat]);

  const renameConversation = useCallback(async (id: number, title: string) => {
    try {
      await chatRename({ id, title });
      setConversations((current) =>
        current.map((row) => (row.id === id ? { ...row, title } : row))
      );
    } catch (caught) {
      toast.error(
        caught instanceof Error ? caught.message : "Could not rename this chat."
      );
      throw caught;
    }
  }, []);

  const showConversation = useCallback(
    (id: number, focus?: ChatFocus) => {
      // A chat that is waiting out its undo window cannot be opened.
      if (isHidden("chat", id)) {
        return;
      }
      // The chat is already open, such as from its row or a search hit. Keep
      // its pane, so a reply that is still coming in is not cut off, and
      // scroll to the hit if there is one.
      if (keepsOpenPane(selectionRef.current, id)) {
        if (focus) {
          changeSelection((current) => ({ ...current, focus }));
        }
        return;
      }
      setError(null);
      changeSelection(() => ({
        focus,
        id,
        kind: "saved",
        load: loadConversation(id),
      }));
      setContextLengthLocked(true);
      setPaneKey((current) => current + 1);
    },
    [changeSelection]
  );

  const openConversation = useCallback(
    (id: number, focus?: ChatFocus) => {
      paneHold.after(() => showConversation(id, focus));
    },
    [paneHold, showConversation]
  );

  const deleteConversation = useCallback(
    (id: number) => {
      const title = allConversations.find((row) => row.id === id)?.title ?? "";
      let closedPane = false;
      deleteWithUndo({
        commit: () => commitChatDelete(id),
        id,
        kind: "chat",
        message: `“${toastTitle(title, "Untitled chat")}” deleted.`,
        onUndo: () => {
          paneHold.after(
            () => {
              if (closedPane) {
                showConversation(id);
              }
            },
            { always: true }
          );
        },
      });
      // Deleting the open chat shows a new chat. Undo reopens it. Both run even
      // if a message in the chat was not kept, since the chat itself is going.
      paneHold.after(
        () => {
          const { current } = selectionRef;
          if (
            current.kind === "saved" &&
            current.id === id &&
            isHidden("chat", id)
          ) {
            closedPane = true;
            showNewChat();
          }
        },
        { always: true }
      );
    },
    [allConversations, paneHold, showConversation, showNewChat]
  );

  const recordCreated = useCallback(
    (id: number, title: string) => {
      const updatedAt = new Date().toISOString();
      setConversations((current) => {
        const without = current.filter((row) => row.id !== id);
        return [{ id, title, updatedAt }, ...without];
      });
      changeSelection((current) => {
        if (current.kind === "saved") {
          return current.id === id ? current : { ...current, id };
        }
        return {
          id,
          kind: "saved",
          load: readyChatLoad({
            contextLength: prefs.contextLength,
            createdAt: updatedAt,
            eventFormat: 27,
            events: [],
            eveSessionId: null,
            id,
            model: prefs.model,
            streamIndex: 0,
            thinking: prefs.thinking,
            title,
            updatedAt,
          }),
        };
      });
      setContextLengthLocked(true);
    },
    [changeSelection, prefs.contextLength, prefs.model, prefs.thinking]
  );

  const selectModel = useCallback(
    (model: string) => {
      const next = { ...prefs, model };
      updatePrefs({ model });
      persistSavedPrefs(next);
    },
    [persistSavedPrefs, prefs, updatePrefs]
  );

  const setThinkingEnabled = useCallback(
    (thinking: boolean) => {
      const next = { ...prefs, thinking };
      updatePrefs({ thinking });
      persistSavedPrefs(next);
    },
    [persistSavedPrefs, prefs, updatePrefs]
  );

  const setContextLength = useCallback(
    (contextLength: number) => {
      if (contextLengthLocked) {
        return;
      }
      const normalized = normalizeContextLength(contextLength);
      const next = { ...prefs, contextLength: normalized };
      updatePrefs({ contextLength: normalized });
      persistSavedPrefs(next);
    },
    [contextLengthLocked, persistSavedPrefs, prefs, updatePrefs]
  );

  const lockContextLength = useCallback(() => {
    setContextLengthLocked(true);
  }, []);

  const actions = useMemo<ChatActions>(
    () => ({
      applyConversationPrefs,
      clearError,
      deleteConversation,
      holdPane,
      lockContextLength,
      newChat,
      openConversation,
      recordCreated,
      refreshList,
      renameConversation,
      selectModel,
      setContextLength,
      setThinkingEnabled,
      showError,
      startOllama,
    }),
    [
      applyConversationPrefs,
      clearError,
      deleteConversation,
      holdPane,
      lockContextLength,
      newChat,
      openConversation,
      recordCreated,
      refreshList,
      renameConversation,
      selectModel,
      setContextLength,
      setThinkingEnabled,
      showError,
      startOllama,
    ]
  );

  const value = useMemo<ChatContextValue>(
    () => ({
      actions,
      meta: emptyMeta,
      state: {
        agent,
        contextLength: prefs.contextLength,
        contextLengthLocked,
        conversations,
        defaultPrefs,
        error,
        listFailed,
        listLoaded,
        models,
        ollamaStart,
        paneKey,
        selectedModel: prefs.model,
        selection,
        thinkingEnabled: prefs.thinking,
      },
    }),
    [
      actions,
      agent,
      contextLengthLocked,
      conversations,
      defaultPrefs,
      error,
      listFailed,
      listLoaded,
      models,
      ollamaStart,
      paneKey,
      prefs,
      selection,
    ]
  );

  return (
    <ChatContext value={value}>
      <OpenConversationContext value={openConversation}>
        {children}
      </OpenConversationContext>
    </ChatContext>
  );
}
