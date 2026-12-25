import type { ChatStatus } from "ai";
import type { ClientSessionState, SessionStreamEvent } from "eve/client";
import { type EveMessage, useEveAgent } from "eve/react";
import { ArrowDownIcon, CornerDownLeftIcon } from "lucide-react";
import { m } from "motion/react";
import {
  type ChangeEvent,
  type ComponentProps,
  Fragment,
  type ReactNode,
  type RefObject,
  Suspense,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";

import {
  type ChatConversation,
  chatSave,
  generateChatEmbeddings,
  getChatAgentToken,
  isMissingRowError,
} from "@/bridge";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  type PromptInputMessage,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ai-elements/prompt-input";
import { AssistantPending } from "@/components/chat/assistant-pending";
import {
  ChatDictateButton,
  ChatDictationTail,
} from "@/components/chat/chat-dictation";
import {
  useChatDraft,
  useChatDraftActions,
} from "@/components/chat/chat-draft";
import {
  ChatAgentAlert,
  ChatErrorAlert,
  ChatOllamaAlert,
} from "@/components/chat/chat-error-alert";
import { MessageBubble } from "@/components/chat/message-bubble";
import { ModelPicker } from "@/components/chat/model-picker";
import { ThoughtSecondsContext } from "@/components/chat/thought-seconds-context";
import {
  ASSISTANT_PROSE_INSET,
  ASSISTANT_PROSE_SPACING,
  TRANSCRIPT_COLUMN_CLASS,
  TRANSCRIPT_FADE_CLASS,
  TRANSCRIPT_GUTTER_CLASS,
} from "@/components/chat/transcript-column";
import {
  type ChatFocus,
  type ChatSelection,
  isChatComposerLocked,
  useChat,
} from "@/components/chat-provider";
import { Clouds } from "@/components/clouds";
import { useDictationActions } from "@/components/dictation-provider";
import { useDream } from "@/components/dream-provider";
import { Hint } from "@/components/hint";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScroller,
} from "@/components/ui/message-scroller";
import { Skeleton } from "@/components/ui/skeleton";
import { useGreetingNow } from "@/hooks/use-greeting-now";
import { shouldShowAssistantPending } from "@/lib/chat/assistant-pending";
import {
  formatChatSaveError,
  formatChatSendError,
  messageTooLongMessage,
} from "@/lib/chat/chat-errors";
import {
  eventsToSaveAfterResume,
  focusMessageId,
  historyMessages,
  splitChatLog,
} from "@/lib/chat/chat-log";
import { chatMessageTooLong } from "@/lib/chat/chat-relay";
import { chatTokenForRequest, chatTokenWaitMs } from "@/lib/chat/chat-token";
import {
  legacyEventFormat,
  onStoredChatsPassChange,
  storedChatsPassConverting,
  storedChatsPassDone,
  storedChatsPassRunning,
} from "@/lib/chat/convert-stored-chats";
import {
  agentDownMessage,
  eveHost,
  withChatAuthorization,
} from "@/lib/chat/eve-host";
import { createGoneSessionFetch } from "@/lib/chat/gone-session";
import { indexChatMessages } from "@/lib/chat/index-chat";
import {
  type ChatLoadPromise,
  loadConversation,
} from "@/lib/chat/load-conversation";
import {
  normalizeChatModelId,
  prefsFromConversation,
} from "@/lib/chat/model-prefs";
import { savedEvent, shownMessage } from "@/lib/chat/reply-drafts";
import {
  agentErrorStep,
  historyClientContext,
  returnToBox,
  type SentMessage,
  unansweredText,
} from "@/lib/chat/session-recovery";
import {
  joinThoughtSeconds,
  sameThoughtSeconds,
  thoughtSeconds,
} from "@/lib/chat/thought-times";
import { formatTodayHeading } from "@/lib/format-date";
import { greetingFor } from "@/lib/greeting";
import { spring } from "@/lib/motion";
import { cn } from "@/lib/utils";

interface PersistPatch {
  events?: SessionStreamEvent[];
  eveSessionId?: string | null;
  streamIndex?: number;
  title?: string;
}

// loadConversation converts a chat saved before eve 1.0, so a loaded chat
// holds eve's current events.
function eventsFromConversation(
  conversation: ChatConversation | null
): SessionStreamEvent[] {
  return [...(conversation?.events ?? [])] as SessionStreamEvent[];
}

function commonPrefixLength(
  left: readonly unknown[],
  right: readonly unknown[]
): number {
  const n = Math.min(left.length, right.length);
  let i = 0;
  while (
    i < n &&
    (left[i] === right[i] ||
      JSON.stringify(left[i]) === JSON.stringify(right[i]))
  ) {
    i += 1;
  }
  return i;
}

function mergeSession(
  previous: ClientSessionState | undefined,
  next: PersistPatch
): ClientSessionState | undefined {
  if (next.eveSessionId === undefined && next.streamIndex === undefined) {
    return previous;
  }
  const sessionId =
    next.eveSessionId === undefined
      ? (previous?.sessionId ?? null)
      : next.eveSessionId;
  if (sessionId === null) {
    return undefined;
  }
  return {
    sessionId,
    streamIndex: next.streamIndex ?? previous?.streamIndex ?? 0,
  };
}

const titleLimit = 60;
const goneSessionFetch = createGoneSessionFetch();

const expiredSessionRestoredMessage =
  "The previous session expired. History was restored into a fresh session.";

// Shown in the message box while chats saved before eve 1.0 are converted.
const convertingPlaceholder =
  "Sage is updating chats from an older version… chat pauses until it finishes.";

/** True while the pass at launch has chats from before eve 1.0 left. */
function useStoredChatsConverting(): boolean {
  return useSyncExternalStore(
    onStoredChatsPassChange,
    storedChatsPassConverting
  );
}

const unconvertedChatMessage =
  "Sage could not update this chat from an older version. You can read it but not reply. Sage tries again the next time you open it.";

/**
 * Loads a pane has already read. A running pane keeps its own copy of the
 * chat, so a load is out of date once its pane is gone: it has none of the
 * turns sent since. A pane that mounts on a used load reads the chat again.
 * Chat stays mounted while other screens show, so this happens only when the
 * whole app shell mounts again, such as after the protect reminder or setup,
 * and under StrictMode.
 */
const usedLoads = new WeakSet<ChatLoadPromise>();
// The read a mounting pane has started for a used load. Rendering twice, as
// StrictMode does, finds it instead of starting a second read. Once a pane
// has shown it, it counts as used, and the next mount reads again.
const rereads = new WeakMap<ChatLoadPromise, ChatLoadPromise>();

function loadForMount(selection: ChatSelection): {
  load: ChatLoadPromise;
  reread: boolean;
} {
  if (selection.kind !== "saved" || !usedLoads.has(selection.load)) {
    return { load: selection.load, reread: false };
  }
  const started = rereads.get(selection.load);
  if (started && !usedLoads.has(started)) {
    return { load: started, reread: true };
  }
  const fresh = loadConversation(selection.id);
  rereads.set(selection.load, fresh);
  return { load: fresh, reread: true };
}

/** The open chat, or a new one, in the Chat tab's pane. */
export function ChatScreen() {
  const {
    state: { paneKey },
  } = useChat();
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <Fragment key={paneKey}>
        <ChatSessionLoad />
      </Fragment>
    </div>
  );
}

function ChatSessionLoad() {
  const {
    state: { selection },
  } = useChat();
  // Decided once, when the pane mounts, and above the Suspense boundary: a
  // component that suspends as it mounts loses its state and would decide
  // again. A new load from the provider, such as a chat that has just saved,
  // takes over from this one.
  const [mounted] = useState(() => ({
    ...loadForMount(selection),
    source: selection.load,
  }));
  const load =
    selection.load === mounted.source ? mounted.load : selection.load;
  useEffect(() => {
    usedLoads.add(load);
    usedLoads.add(selection.load);
  }, [load, selection.load]);
  // A search hit scrolls the chat to its message, whether it opens the chat or
  // finds it already open. A chat read again, as when the whole app shell
  // mounts again, opens at its end instead.
  const focus =
    selection.kind === "saved" && !mounted.reread ? selection.focus : undefined;
  return (
    <Suspense fallback={<ChatSessionFallback />}>
      <ChatSession focus={focus} load={load} />
    </Suspense>
  );
}

function ChatSession({
  focus,
  load,
}: {
  focus: ChatFocus | undefined;
  load: ChatLoadPromise;
}) {
  const result = use(load);
  if (result.kind === "failed") {
    return <ChatLoadFailed message={result.message} />;
  }
  return <ChatTurn conversation={result.conversation} focus={focus} />;
}

function ChatTurn({
  conversation,
  focus,
}: {
  conversation: ChatConversation | null;
  focus?: ChatFocus;
}) {
  const {
    actions: { applyConversationPrefs, recordCreated, refreshList, showError },
    state: {
      agent: agentLoad,
      contextLength,
      defaultPrefs,
      selectedModel,
      thinkingEnabled,
    },
  } = useChat();
  const { setText } = useChatDraftActions();
  const idRef = useRef<number | null>(conversation?.id ?? null);
  const titleRef = useRef(conversation?.title ?? "");
  const eventsRef = useRef<SessionStreamEvent[]>(
    eventsFromConversation(conversation)
  );
  const persistedEventsRef = useRef<SessionStreamEvent[]>(
    eventsFromConversation(conversation)
  );
  const sessionRef = useRef<ClientSessionState | undefined>(
    sessionFromRow(conversation)
  );
  const persistChainRef = useRef(Promise.resolve());
  const aliveRef = useRef<boolean>(true);
  const recoveringRef = useRef<boolean>(false);
  const recoveredRef = useRef<{ used: boolean }>({ used: false });
  const lastSentRef = useRef<SentMessage | null>(null);
  const pendingResendRef = useRef<string | null>(null);
  const [recoveryCount, setRecoveryCount] = useState(0);
  const initialPrefs = conversation
    ? prefsFromConversation(conversation, defaultPrefs)
    : {
        contextLength,
        model: selectedModel,
        thinking: thinkingEnabled,
      };
  const selectedModelRef = useRef(initialPrefs.model);
  const thinkingEnabledRef = useRef(initialPrefs.thinking);
  const contextLengthRef = useRef(initialPrefs.contextLength);
  const pickerRestored = useRef(conversation === null);
  if (pickerRestored.current) {
    selectedModelRef.current = selectedModel;
    thinkingEnabledRef.current = thinkingEnabled;
    contextLengthRef.current = contextLength;
  }

  // The refs never change, so the object is built once and the turn gets the
  // same one on every render.
  const [turnRefs] = useState<TurnRefs>(() => ({
    aliveRef,
    contextLengthRef,
    idRef,
    lastSentRef,
    pendingResendRef,
    recoveringRef,
    selectedModelRef,
    sessionRef,
    thinkingEnabledRef,
  }));

  useLayoutEffect(() => {
    if (conversation) {
      applyConversationPrefs(conversation);
    }
    pickerRestored.current = true;
  }, [applyConversationPrefs, conversation]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const persist = useCallback(
    (next: PersistPatch) => {
      persistChainRef.current = persistChainRef.current
        .catch(() => undefined)
        .then(() =>
          applyPersistPatch(next, {
            aliveRef,
            contextLengthRef,
            eventsRef,
            idRef,
            persistedEventsRef,
            recordCreated,
            refreshList,
            selectedModelRef,
            sessionRef,
            thinkingEnabledRef,
            titleRef,
          })
        );
      return persistChainRef.current;
    },
    [recordCreated, refreshList]
  );

  // Settles when the save is done, or has failed and said so.
  const persistLater = useCallback(
    (next: PersistPatch) =>
      persist(next).catch((error: unknown) => {
        if (!isPaneAlive(aliveRef) || isMissingRowError(error)) {
          return;
        }
        showError(formatChatSaveError(error));
      }),
    [persist, showError]
  );

  const recoverDeadSession = useCallback(
    (unanswered: string | null): boolean => {
      // The ref starts false and is set true after the first 409 so a second
      // failure in this conversation does not remount again.
      if (recoveredRef.current.used || sessionRef.current === undefined) {
        return false;
      }
      recoveredRef.current.used = true;
      recoveringRef.current = true;
      pendingResendRef.current = unanswered;
      persist({ eveSessionId: null, streamIndex: 0 })
        .then(() => {
          if (!isPaneAlive(aliveRef)) {
            return;
          }
          setRecoveryCount((count) => count + 1);
          toast.info(expiredSessionRestoredMessage);
        })
        .catch((error: unknown) => {
          if (!isPaneAlive(aliveRef)) {
            return;
          }
          recoveringRef.current = false;
          recoveredRef.current.used = false;
          pendingResendRef.current = null;
          if (unanswered !== null) {
            returnToBox(unanswered, lastSentRef, setText);
          }
          if (isMissingRowError(error)) {
            return;
          }
          showError(formatChatSaveError(error));
        });
      return true;
    },
    [persist, setText, showError]
  );

  const downCopy =
    agentLoad.kind === "down" ? agentLoad.message : agentDownMessage();
  const initialSession =
    recoveryCount === 0 ? sessionFromRow(conversation) : undefined;

  return (
    <ChatTurnSession
      downCopy={downCopy}
      focus={focus}
      initialEvents={eventsRef.current}
      initialSession={initialSession}
      key={recoveryCount}
      persist={persist}
      persistLater={persistLater}
      // A chat that failed to convert opens converted in memory only.
      // Saving would mix the two formats, so it can't be continued.
      readOnly={conversation?.eventFormat === legacyEventFormat}
      recoverDeadSession={recoverDeadSession}
      refs={turnRefs}
      setText={setText}
    />
  );
}

/** The refs a turn shares with its pane. Their identity never changes. */
interface TurnRefs {
  aliveRef: RefObject<boolean>;
  contextLengthRef: RefObject<number>;
  idRef: RefObject<number | null>;
  lastSentRef: RefObject<SentMessage | null>;
  pendingResendRef: RefObject<string | null>;
  recoveringRef: RefObject<boolean>;
  selectedModelRef: RefObject<string>;
  sessionRef: RefObject<ClientSessionState | undefined>;
  thinkingEnabledRef: RefObject<boolean>;
}

function ChatTurnSession({
  downCopy,
  focus,
  initialEvents,
  initialSession,
  persist,
  persistLater,
  readOnly,
  recoverDeadSession,
  refs,
  setText,
}: {
  downCopy: string;
  focus?: ChatFocus;
  initialEvents: SessionStreamEvent[];
  initialSession: ClientSessionState | undefined;
  persist: (next: PersistPatch) => Promise<void>;
  persistLater: (next: PersistPatch) => Promise<void>;
  readOnly: boolean;
  recoverDeadSession: (unanswered: string | null) => boolean;
  refs: TurnRefs;
  setText: (text: string) => void;
}) {
  const {
    aliveRef,
    contextLengthRef,
    idRef,
    lastSentRef,
    pendingResendRef,
    recoveringRef,
    selectedModelRef,
    sessionRef,
    thinkingEnabledRef,
  } = refs;
  const {
    actions: { clearError, holdPane, lockContextLength, showError },
    state: { agent: chatAgent, models },
  } = useChat();
  const {
    state: { running: dreaming },
  } = useDream();
  const converting = useStoredChatsConverting();
  const { leave: leaveDictation } = useDictationActions();
  // eve resumes only the chat's last session. The sessions before it, and
  // every session once the last one can no longer run, show as they were
  // saved, above the live session's messages.
  const resumable = initialSession !== undefined;
  const [log] = useState(() => splitChatLog(initialEvents, initialSession));
  const [pastMessages] = useState(() => historyMessages(log.history));
  // eve never saves clientContext in the session, so every send in this
  // pane carries what was said in the history sessions, even once a live
  // session holds turns of its own.
  const [historyContext] = useState(() =>
    log.history.length > 0 ? historyClientContext(log.history) : undefined
  );
  // How many of the live session's events are saved. Null until the first
  // render, which holds the events the chat opened with.
  const savedLiveCountRef = useRef<number | null>(null);
  const liveEventsRef = useRef<readonly SessionStreamEvent[]>(log.live);

  const handleAgentError = useCallback(
    (error: unknown) => {
      if (!isPaneAlive(aliveRef)) {
        return;
      }
      const unanswered = unansweredText(
        lastSentRef.current,
        liveEventsRef.current
      );
      const step = agentErrorStep(error, unanswered, pendingResendRef.current);
      if (step === "ignore") {
        return;
      }
      // A send, the resume of a reopened chat, or the open stream of an idle
      // one can learn that the session no longer runs. eve reports a stranded
      // session on resume, so recover there too instead of showing an error.
      if (step === "recover" && recoverDeadSession(unanswered)) {
        return;
      }
      if (unanswered !== null) {
        returnToBox(unanswered, lastSentRef, setText);
      }
      showError(formatChatSendError(error, downCopy));
    },
    [
      aliveRef,
      downCopy,
      lastSentRef,
      pendingResendRef,
      recoverDeadSession,
      setText,
      showError,
    ]
  );

  // True until the server has taken a message, or the send has failed.
  const sendingRef = useRef<boolean>(false);
  // True from Return until that send has settled, so a second Return in
  // that time sends nothing.
  const submittingRef = useRef<boolean>(false);
  // Waits for the save of a chat's first session id. A message is part of its
  // chat only once that id is saved, so the pane keeps its place until then.
  const sessionSavedRef = useRef<((saved?: Promise<void>) => void) | null>(
    null
  );

  const agent = useEveAgent({
    baseUrl: eveHost(),
    fetch: goneSessionFetch,
    // eve calls this for every request, each retry of the stream included, and
    // sends nothing until it answers.
    headers: async (): Promise<Record<string, string>> => {
      const token = await chatTokenForRequest({
        read: getChatAgentToken,
        waitMs: sendingRef.current ? 0 : chatTokenWaitMs,
      });
      const headers: Record<string, string> = {
        "x-sage-context-length": String(contextLengthRef.current),
        "x-sage-think": thinkingEnabledRef.current ? "1" : "0",
      };
      const model = normalizeChatModelId(selectedModelRef.current);
      if (model.length > 0) {
        headers["x-sage-model"] = model;
      }
      // A saved chat names itself, so the chat search leaves it out.
      if (idRef.current !== null) {
        headers["x-sage-chat-id"] = String(idRef.current);
      }
      return withChatAuthorization(headers, token);
    },
    initialEvents: log.live,
    initialSession,
    onError: (error) => {
      handleAgentError(error);
    },
    onFinish: (snapshot) => {
      savedLiveCountRef.current = snapshot.events.length;
      persistLater({
        events: [...log.history, ...snapshot.events],
        eveSessionId: recoveringRef.current
          ? null
          : (snapshot.session?.sessionId ?? null),
        streamIndex: recoveringRef.current
          ? 0
          : (snapshot.session?.streamIndex ?? 0),
      });
    },
    onSessionChange: (session) => {
      if (recoveringRef.current) {
        return;
      }
      // eve moves the cursor on every line it stores. Only a new session id
      // is saved here; onFinish saves the cursor with the turn's events.
      if (
        (sessionRef.current?.sessionId ?? null) === (session?.sessionId ?? null)
      ) {
        return;
      }
      const saved = persistLater({
        eveSessionId: session?.sessionId ?? null,
        streamIndex: session?.streamIndex ?? 0,
      });
      sessionSavedRef.current?.(saved);
      sessionSavedRef.current = null;
    },
    prepareSend:
      historyContext === undefined
        ? undefined
        : (input) =>
            input.clientContext === undefined
              ? { ...input, clientContext: historyContext }
              : input,
    resume: resumable,
  });

  liveEventsRef.current = agent.events;
  const handleAgentErrorRef = useRef(handleAgentError);
  handleAgentErrorRef.current = handleAgentError;
  const { send: sendToAgent } = agent;
  const sendTurn = useCallback(
    async (text: string) => {
      lastSentRef.current = { deliveryId: null, text };
      sendingRef.current = true;
      try {
        const { deliveryId } = await sendToAgent(text);
        lastSentRef.current = { deliveryId, text };
      } finally {
        sendingRef.current = false;
      }
    },
    [lastSentRef, sendToAgent]
  );

  // A turn that settled while no pane was open comes back when the chat
  // resumes, with no onFinish. Once the session is idle, save it.
  const { events: liveEvents, session: liveSession, status } = agent;
  useEffect(() => {
    if (savedLiveCountRef.current === null) {
      savedLiveCountRef.current = liveEvents.length;
      return;
    }
    const events = eventsToSaveAfterResume(
      log,
      liveEvents,
      savedLiveCountRef.current
    );
    if (status !== "idle" || recoveringRef.current || events === null) {
      return;
    }
    savedLiveCountRef.current = liveEvents.length;
    persistLater({
      events,
      eveSessionId: liveSession?.sessionId ?? null,
      streamIndex: liveSession?.streamIndex ?? 0,
    });
  }, [liveEvents, liveSession, log, persistLater, recoveringRef, status]);

  useEffect(() => {
    recoveringRef.current = false;
    const next = pendingResendRef.current;
    if (next === null) {
      return;
    }
    // Fire the resend on a timer, not in the effect body. In dev, StrictMode
    // runs mount effects, then their cleanups (which detach the store and abort
    // any in-flight turn), then the effects again. A send started in the effect
    // body is aborted by that cleanup and fails silently — the message never
    // reaches the server. The first pass only schedules; its cleanup clears the
    // timer; the second pass schedules the send that actually runs.
    const timer = window.setTimeout(() => {
      if (pendingResendRef.current !== next) {
        return;
      }
      pendingResendRef.current = null;
      const send = async () => {
        await sendTurn(next);
      };
      send().catch((error: unknown) => {
        handleAgentErrorRef.current(error);
      });
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [pendingResendRef, recoveringRef, sendTurn]);

  const busy = agent.status === "busy";
  // A reply shows only the text after a stray `</think>`, while it streams
  // and once it is saved.
  const messages = useMemo(
    () => [...pastMessages, ...agent.messages].map(shownMessage),
    [agent.messages, pastMessages]
  );
  // Messages already here when this pane opens do not animate, even if the
  // chat is still streaming. Only ones that arrive after do.
  const [openingMessageIds] = useState(
    () => new Set(messages.map((item) => item.id))
  );
  const pending = shouldShowAssistantPending(messages, agent.status);
  const thoughtTimes = useThoughtTimes(log.history, agent.events);
  // eve reports "resuming" while a reattached session catches up; submission
  // would fail against the open resume stream, so block it until ready.
  const resuming = agent.status === "resuming";
  const agentReady = chatAgent.kind === "ready";
  let submitStatus: ChatStatus = "ready";
  if (resuming || pending) {
    submitStatus = "submitted";
  } else if (busy) {
    submitStatus = "streaming";
  }

  const handleSubmit = useCallback(
    (message: PromptInputMessage) => {
      const next = message.text.trim();
      if (
        next.length === 0 ||
        !agentReady ||
        busy ||
        resuming ||
        readOnly ||
        submittingRef.current ||
        // The pass at launch has not finished. The text stays in the box.
        storedChatsPassRunning() ||
        isChatComposerLocked({ agent: chatAgent, converting, dreaming, models })
      ) {
        return;
      }
      // The text stays in the box.
      if (chatMessageTooLong(next)) {
        showError(messageTooLongMessage);
        return;
      }
      lockContextLength();
      clearError();
      lastSentRef.current = { deliveryId: null, text: next };
      // Sending ends dictation. Grey words that have not settled are not sent.
      leaveDictation("chat");
      setText("");
      submittingRef.current = true;
      let sessionSaved: Promise<void> = Promise.resolve();
      const send = async () => {
        // While Sage's Chat server is gone this fails, before a new chat is
        // saved and before eve shows the message as part of the chat.
        await chatTokenForRequest({ read: getChatAgentToken, waitMs: 0 });
        // A turn could read chats the launch pass is still renumbering.
        // Return does nothing while that pass runs, so this does not wait.
        await storedChatsPassDone();
        // The pane closed during the wait, as on a lock. A closed pane sends
        // nothing: no chat would show the message or its reply.
        if (!isPaneAlive(aliveRef)) {
          return;
        }
        if (idRef.current === null) {
          await persist({ events: [], title: clipTitle(next) });
          if (!isPaneAlive(aliveRef)) {
            return;
          }
        }
        if (sessionRef.current === undefined) {
          sessionSaved = new Promise<void>((resolve) => {
            sessionSavedRef.current = resolve;
          });
        }
        await sendTurn(next);
      };
      const sent = send()
        .catch((error: unknown) => {
          // No session id is coming, so nothing waits for its save.
          sessionSavedRef.current?.();
          sessionSavedRef.current = null;
          handleAgentError(error);
        })
        .finally(() => {
          submittingRef.current = false;
        });
      // Until the message is part of this chat, New chat or another chat in
      // the pane would cut it off. They wait for this.
      holdPane(sent.then(() => sessionSaved));
    },
    [
      aliveRef,
      agentReady,
      busy,
      chatAgent,
      clearError,
      converting,
      dreaming,
      handleAgentError,
      holdPane,
      idRef,
      lastSentRef,
      leaveDictation,
      lockContextLength,
      models,
      persist,
      readOnly,
      resuming,
      sendTurn,
      sessionRef,
      setText,
      showError,
    ]
  );

  useEffect(() => {
    if (readOnly) {
      showError(unconvertedChatMessage);
    }
  }, [readOnly, showError]);

  const stopTurn = useCallback(() => {
    agent.cancel().catch(() => undefined);
  }, [agent]);

  // A new chat greets you, with the message box in the middle. The first
  // message moves the box to the bottom. The box stays the same element, so
  // it keeps focus through the move.
  const welcome = messages.length === 0 && initialEvents.length === 0;

  return (
    <ChatPane className={cn(welcome && "relative justify-center pb-24")}>
      {welcome ? <ChatWelcome /> : null}
      {messages.length > 0 ? (
        <ChatTranscriptShell
          busy={busy}
          outside={
            <SearchMessageFocus
              events={initialEvents}
              focus={focus}
              messages={messages}
              session={initialSession}
            />
          }
        >
          <ThoughtSecondsContext value={thoughtTimes}>
            {messages.map((item, index) => (
              <MessageScrollerItem
                className={TRANSCRIPT_ITEM_CLASS}
                // eve shows a sent message under a temporary id, then swaps in
                // the server's. Keyed by id, the row would be replaced, and the
                // scroller jumps to the chat's first message when a row is
                // replaced. Messages only ever arrive at the end, so the
                // position is stable.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                key={index}
                messageId={item.id}
                scrollAnchor={item.role === "user"}
              >
                <MessageArrival
                  arriving={busy && !openingMessageIds.has(item.id)}
                >
                  <MessageBubble message={item} />
                </MessageArrival>
                {pending && index === messages.length - 1 ? (
                  <AssistantPending />
                ) : null}
              </MessageScrollerItem>
            ))}
          </ThoughtSecondsContext>
        </ChatTranscriptShell>
      ) : null}
      <ChatComposerBar welcome={welcome}>
        <ChatPromptForm
          dictation
          onStop={stopTurn}
          onSubmit={handleSubmit}
          submitBlocked={!agentReady || resuming || readOnly}
          submitStatus={submitStatus}
        />
      </ChatComposerBar>
    </ChatPane>
  );
}

/**
 * A message that arrives during a turn rises into place. Messages that are
 * already there when a saved chat opens do not move. Only opacity and
 * position change, because a height change would fight the scroll to the
 * bottom.
 */
function MessageArrival({
  arriving,
  children,
}: {
  arriving: boolean;
  children: ReactNode;
}) {
  return (
    <m.div
      animate={{ opacity: 1, y: 0 }}
      className="empty:hidden"
      initial={arriving ? { opacity: 0, y: 16 } : false}
      transition={spring}
    >
      {children}
    </m.div>
  );
}

function ChatSessionFallback() {
  return (
    <ChatPane aria-busy="true" aria-label="Loading conversation">
      <ChatTranscriptShell>
        <MessageScrollerItem>
          <ConversationSkeleton />
        </MessageScrollerItem>
      </ChatTranscriptShell>
      <ChatComposerBar>
        <ChatPromptForm
          onSubmit={ignoreSubmit}
          submitBlocked
          submitStatus="ready"
        />
      </ChatComposerBar>
    </ChatPane>
  );
}

function ChatLoadFailed({ message }: { message: string }) {
  return (
    <ChatPane>
      <ChatEmptyState description={message} title="Could not open that chat" />
      <ChatComposerBar>
        <ChatPromptForm
          onSubmit={ignoreSubmit}
          submitBlocked
          submitStatus="ready"
        />
      </ChatComposerBar>
    </ChatPane>
  );
}

function ChatPane({ children, className, ...props }: ComponentProps<"div">) {
  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)} {...props}>
      {children}
    </div>
  );
}

const searchFocusMs = 1600;

function SearchMessageFocus({
  events,
  focus,
  messages,
  session,
}: {
  events: readonly SessionStreamEvent[];
  focus?: ChatFocus;
  messages: readonly EveMessage[];
  session: ClientSessionState | undefined;
}) {
  const { scrollToEnd, scrollToMessage } = useMessageScroller();
  const targetId =
    focus === undefined
      ? null
      : focusMessageId(events, session, focus, messages);
  const hasTarget =
    targetId !== null && messages.some((message) => message.id === targetId);

  // Runs after the scroller has opened the chat at its end, so the search
  // hit wins.
  useLayoutEffect(() => {
    if (focus === undefined) {
      return;
    }
    if (targetId === null) {
      scrollToEnd();
      return;
    }
    if (!hasTarget) {
      return;
    }
    // The row carries the id too, so ask for the bubble inside it, which has
    // the ring.
    const node = document.querySelector(
      `[data-slot="message-scroller-item"] [data-message-id="${CSS.escape(targetId)}"]`
    );
    if (!(node instanceof HTMLElement)) {
      scrollToEnd();
      return;
    }
    node.dataset.searchFocus = "";
    scrollToMessage(targetId, { align: "center" });
    // Rows near the target draw at their real height only once they are on
    // screen, so center it again on the next frame.
    const frame = window.requestAnimationFrame(() => {
      scrollToMessage(targetId, { align: "center" });
    });
    const timer = window.setTimeout(() => {
      delete node.dataset.searchFocus;
    }, searchFocusMs);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      delete node.dataset.searchFocus;
    };
  }, [focus, hasTarget, scrollToEnd, scrollToMessage, targetId]);

  return null;
}

/**
 * A transcript row. The pending leaf sits inside the last row rather than in a
 * row of its own: the scroller anchors a sent message when rows are added, and
 * swapping one row for another in the same render would make it jump to the
 * chat's first message. A row whose message shows nothing takes no space, and
 * a row with a search hit draws past its edge so the ring shows.
 */
const TRANSCRIPT_ITEM_CLASS =
  "flex flex-col gap-6 has-[>:only-child:empty]:hidden has-[[data-search-focus]]:[content-visibility:visible]";

/**
 * The scrolling transcript. Sending a message moves it near the top, and the
 * reply follows below it until it fills the view.
 */
function ChatTranscriptShell({
  busy = false,
  children,
  outside,
}: {
  /** True while a reply streams, so a screen reader reads it once when done. */
  busy?: boolean;
  children: ReactNode;
  /** Parts that use the scroller but are not transcript rows. */
  outside?: ReactNode;
}) {
  return (
    <MessageScrollerProvider autoScroll>
      <MessageScroller
        className={cn(
          "min-h-0 flex-1",
          TRANSCRIPT_GUTTER_CLASS,
          TRANSCRIPT_FADE_CLASS
        )}
      >
        <MessageScrollerViewport className="hide-scrollbar scroll-fade-none scrollbar-none">
          <MessageScrollerContent
            aria-busy={busy}
            className={cn(TRANSCRIPT_COLUMN_CLASS, "py-6")}
          >
            {children}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <Hint label="Scroll to latest">
          <MessageScrollerButton
            aria-label="Scroll to latest message"
            className="bg-surface hover:bg-accent dark:hover:bg-muted rounded-full"
            size="icon"
            variant="outline"
          >
            <ArrowDownIcon />
          </MessageScrollerButton>
        </Hint>
      </MessageScroller>
      {outside}
    </MessageScrollerProvider>
  );
}

function ChatEmptyState({
  description,
  title,
}: {
  description: string;
  title: string;
}) {
  return (
    <Empty className={cn("min-h-0", TRANSCRIPT_GUTTER_CLASS)}>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/**
 * The top of a new chat: faint, still clouds near the edges, then today's
 * date and a greeting over the message box.
 */
function ChatWelcome() {
  const now = useGreetingNow();
  return (
    <>
      <Clouds
        className="clouds-edges pointer-events-none absolute inset-0"
        still
        tone="faint"
      />
      <div
        className={cn(
          TRANSCRIPT_GUTTER_CLASS,
          "relative flex flex-col items-center gap-2 pb-4 text-center"
        )}
      >
        <p className="text-muted-foreground text-sm font-medium">
          {formatTodayHeading(now)}
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">
          {greetingFor(now)}
        </h1>
      </div>
    </>
  );
}

function ChatComposerBar({
  children,
  welcome = false,
}: {
  children: ReactNode;
  /** On a new chat the box sits under the greeting, over the clouds. */
  welcome?: boolean;
}) {
  return (
    <div
      className={cn(
        TRANSCRIPT_GUTTER_CLASS,
        "shrink-0 pt-3 pb-5",
        welcome ? "relative" : "bg-background/80 backdrop-blur"
      )}
      data-slot="chat-composer-bar"
    >
      <div className={cn(TRANSCRIPT_COLUMN_CLASS, "flex flex-col gap-2")}>
        <ChatErrorAlert />
        <ChatAgentAlert />
        <ChatOllamaAlert />
        {children}
      </div>
    </div>
  );
}

function ChatPromptForm({
  dictation = false,
  onStop,
  onSubmit,
  submitBlocked,
  submitStatus,
}: {
  /** Show the mic. Only a live conversation can take dictated words. */
  dictation?: boolean;
  onStop?: () => void;
  onSubmit: (message: PromptInputMessage) => void;
  /** Sending is not possible yet, whatever the box holds. */
  submitBlocked: boolean;
  submitStatus: ChatStatus;
}) {
  const { state } = useChat();
  const {
    state: { running: dreaming },
  } = useDream();
  const converting = useStoredChatsConverting();
  const locked = isChatComposerLocked({ ...state, converting, dreaming });
  // The form never reads the text. Only the two leaves below do, so a
  // keystroke redraws them and not the model picker or the rest of the form.
  return (
    <PromptInput className="w-full" onSubmit={onSubmit}>
      <PromptInputBody className="relative w-full">
        <ChatPromptTextarea
          converting={converting}
          dreaming={dreaming}
          locked={locked}
        />
        {dictation ? <ChatDictationTail /> : null}
      </PromptInputBody>
      <PromptInputFooter>
        <PromptInputTools className="gap-0">
          <ModelPicker />
          {dictation ? <ChatDictateButton locked={locked} /> : null}
        </PromptInputTools>
        <ChatPromptSubmit
          blocked={locked || submitBlocked}
          onStop={onStop}
          status={submitStatus}
        />
      </PromptInputFooter>
    </PromptInput>
  );
}

function ChatPromptTextarea({
  converting,
  dreaming,
  locked,
}: {
  converting: boolean;
  dreaming: boolean;
  locked: boolean;
}) {
  const {
    actions: { setText },
    state: { text },
  } = useChatDraft();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const onPromptChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      setText(event.currentTarget.value);
    },
    [setText]
  );
  useLayoutEffect(() => {
    if (text.length === 0) {
      textareaRef.current?.scrollTo(0, 0);
    }
  }, [text]);
  let placeholder = "What's on your mind?";
  if (converting) {
    placeholder = convertingPlaceholder;
  } else if (dreaming) {
    placeholder = "Sage is dreaming… chat pauses until it finishes.";
  }
  // The placeholder is drawn here, not by the textarea. WebKit sizes a native
  // placeholder in a field-sizing textarea once and can keep a narrow width
  // after the box empties, cutting the text off until something restyles it.
  return (
    <>
      <PromptInputTextarea
        aria-label="Message"
        aria-placeholder={placeholder}
        className="shrink-0"
        disabled={locked}
        onChange={onPromptChange}
        placeholder=""
        ref={textareaRef}
        value={text}
      />
      {text.length === 0 ? (
        <span
          aria-hidden="true"
          className="text-muted-foreground pointer-events-none absolute inset-x-0 top-0 px-5 pt-4 text-sm"
        >
          {placeholder}
        </span>
      ) : null}
    </>
  );
}

function ChatPromptSubmit({
  blocked,
  onStop,
  status,
}: {
  blocked: boolean;
  onStop?: () => void;
  status: ChatStatus;
}) {
  const {
    state: { text },
  } = useChatDraft();
  // While a reply is on its way the button stops it, so it needs no text.
  const busy = status === "submitted" || status === "streaming";
  // A plain icon, like the mic beside the model picker. Send is a Return
  // arrow. Stop, the spinner, and the error mark stay as they are.
  return (
    <PromptInputSubmit
      className="text-muted-foreground hover:text-foreground hover:!bg-foreground/6 rounded-lg"
      disabled={blocked || (!busy && text.trim().length === 0)}
      onStop={onStop}
      status={status}
      variant="ghost"
    >
      {busy || status === "error" ? undefined : (
        <CornerDownLeftIcon className="size-4" />
      )}
    </PromptInputSubmit>
  );
}

function ConversationSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <UserMessageSkeleton />
      <AssistantMessageSkeleton>
        <AssistantRowSkeleton className="w-24" />
        <AssistantRowSkeleton className="w-36" />
        <AssistantProseSkeleton>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-4/5" />
        </AssistantProseSkeleton>
      </AssistantMessageSkeleton>
      <UserMessageSkeleton />
      <AssistantMessageSkeleton>
        <AssistantProseSkeleton>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/4" />
        </AssistantProseSkeleton>
      </AssistantMessageSkeleton>
    </div>
  );
}

function UserMessageSkeleton() {
  return (
    <div
      className="bg-bubble ml-auto min-h-10 w-1/2 rounded-2xl"
      data-role="user"
    />
  );
}

function AssistantMessageSkeleton({ children }: { children: ReactNode }) {
  return (
    <div className="flex w-full justify-start" data-role="assistant">
      <div className="flex w-full flex-col gap-1">{children}</div>
    </div>
  );
}

function AssistantRowSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn("flex h-8 items-center", ASSISTANT_PROSE_INSET)}>
      <Skeleton className={cn("h-3.5", className)} />
    </div>
  );
}

function AssistantProseSkeleton({ children }: { children: ReactNode }) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2",
        ASSISTANT_PROSE_INSET,
        ASSISTANT_PROSE_SPACING
      )}
    >
      {children}
    </div>
  );
}

function ignoreSubmit(_message: PromptInputMessage) {
  // Pending and failed panes keep the composer visible but cannot send.
}

/**
 * Thinking times for the transcript, by part id. The saved sessions are read
 * once. The map keeps its identity until a time changes, so thinking rows
 * re-render only when one does, not on every streamed token.
 */
function useThoughtTimes(
  history: readonly SessionStreamEvent[],
  live: readonly SessionStreamEvent[]
): ReadonlyMap<string, number> {
  const [saved] = useState(() => thoughtSeconds(history));
  const next = useMemo(
    () => joinThoughtSeconds(saved, thoughtSeconds(live)),
    [saved, live]
  );
  const [times, setTimes] = useState<ReadonlyMap<string, number>>(next);
  if (times !== next && !sameThoughtSeconds(times, next)) {
    setTimes(next);
  }
  return times;
}

function isPaneAlive(aliveRef: RefObject<boolean>): boolean {
  return aliveRef.current;
}

function sameSession(
  left: ClientSessionState | undefined,
  right: ClientSessionState | undefined
): boolean {
  return (
    (left?.sessionId ?? null) === (right?.sessionId ?? null) &&
    (left?.streamIndex ?? 0) === (right?.streamIndex ?? 0)
  );
}

async function applyPersistPatch(
  next: PersistPatch,
  refs: Pick<
    TurnRefs,
    | "aliveRef"
    | "contextLengthRef"
    | "idRef"
    | "selectedModelRef"
    | "sessionRef"
    | "thinkingEnabledRef"
  > & {
    eventsRef: RefObject<SessionStreamEvent[]>;
    persistedEventsRef: RefObject<SessionStreamEvent[]>;
    recordCreated: (id: number, title: string) => void;
    refreshList: () => Promise<void>;
    titleRef: RefObject<string>;
  }
): Promise<void> {
  if (!isPaneAlive(refs.aliveRef)) {
    return;
  }
  const previousTitle = refs.titleRef.current;
  const previousEvents = refs.persistedEventsRef.current;
  const previousSession = refs.sessionRef.current;
  if (next.title !== undefined) {
    refs.titleRef.current = next.title;
  }
  if (next.events !== undefined) {
    refs.eventsRef.current = next.events;
  }
  refs.sessionRef.current = mergeSession(refs.sessionRef.current, next);
  const session = refs.sessionRef.current;
  const created = refs.idRef.current === null;
  const nextEvents = refs.eventsRef.current;
  const baseSeq = commonPrefixLength(previousEvents, nextEvents);
  if (
    isUnchangedSave({
      baseSeq,
      created,
      nextEvents,
      previousEvents,
      previousSession,
      previousTitle,
      session,
      title: refs.titleRef.current,
    })
  ) {
    return;
  }
  try {
    const id = await chatSave({
      baseSeq,
      contextLength: refs.contextLengthRef.current,
      events: JSON.stringify(nextEvents.slice(baseSeq).map(savedEvent)),
      eveSessionId: session?.sessionId ?? null,
      id: refs.idRef.current,
      model: normalizeChatModelId(refs.selectedModelRef.current),
      streamIndex: session?.streamIndex ?? 0,
      thinking: refs.thinkingEnabledRef.current,
      title: refs.titleRef.current || "New chat",
    });
    if (!isPaneAlive(refs.aliveRef)) {
      return;
    }
    refs.idRef.current = id;
    refs.persistedEventsRef.current = nextEvents;
    if (created) {
      refs.recordCreated(id, refs.titleRef.current || "New chat");
    }
    // New events come from a finished reply. Index its messages for the chat
    // search without holding up the next save. A failure leaves them for the
    // next reply or the pending pass.
    if (baseSeq < nextEvents.length) {
      indexChatMessages(id, generateChatEmbeddings).catch(() => undefined);
    }
    await refs.refreshList();
  } catch (error) {
    if (!isPaneAlive(refs.aliveRef) || isMissingRowError(error)) {
      return;
    }
    throw error;
  }
}

function isUnchangedSave({
  baseSeq,
  created,
  nextEvents,
  previousEvents,
  previousSession,
  previousTitle,
  session,
  title,
}: {
  baseSeq: number;
  created: boolean;
  nextEvents: readonly unknown[];
  previousEvents: readonly unknown[];
  previousSession: ClientSessionState | undefined;
  previousTitle: string;
  session: ClientSessionState | undefined;
  title: string;
}): boolean {
  if (
    created ||
    title !== previousTitle ||
    !sameSession(previousSession, session)
  ) {
    return false;
  }
  if (previousEvents.length !== nextEvents.length) {
    return false;
  }
  return baseSeq === nextEvents.length;
}

function sessionFromRow(
  conversation: ChatConversation | null
): ClientSessionState | undefined {
  if (conversation?.eveSessionId) {
    return {
      sessionId: conversation.eveSessionId,
      streamIndex: conversation.streamIndex,
    };
  }
  return undefined;
}

function clipTitle(text: string): string {
  const trimmed = text.trim().replace(/\s+/gu, " ");
  if (trimmed.length <= titleLimit) {
    return trimmed;
  }
  return `${trimmed.slice(0, titleLimit - 1)}…`;
}
