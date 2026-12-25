import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useChat } from "@/components/chat-provider";
import {
  type JournalActions,
  type JournalViewState,
  useJournalActions,
  useJournalView,
} from "@/components/journal-context";
import { useMemories } from "@/components/memories-provider";
import { useMemoryFeature } from "@/components/memory-feature-provider";
import { useSettings } from "@/components/settings-context";
import {
  hashMatches,
  isNewChatSaved,
  isNewEntrySaved,
  navigationOverridesPendingMemoryRoute,
  planChatRoute,
  pushRoute,
  type Route,
  readRoute,
  replaceRoute,
  routeForMemoryFeature,
  routeFromState,
  routesEqual,
} from "@/lib/route";

interface JournalApi {
  actions: JournalActions;
  state: JournalViewState;
}
type ChatApi = ReturnType<typeof useChat>;
type MemoriesApi = ReturnType<typeof useMemories>;
type SettingsApi = ReturnType<typeof useSettings>;

/**
 * Keeps the URL hash in sync with the current section, open journal entry,
 * open chat, Memories tab and open topic, and Settings dialog so Cmd+R,
 * back/forward, and an unlock restore the same place. Answers true once the
 * hash Sage opened with has been applied, so the screen on show is the real
 * one.
 */
export function useRouteSync(): boolean {
  const [applied, setApplied] = useState(false);
  const journalActions = useJournalActions();
  const journalView = useJournalView();
  const journal = useMemo<JournalApi>(
    () => ({ actions: journalActions, state: journalView }),
    [journalActions, journalView]
  );
  const chat = useChat();
  const memories = useMemories();
  const settings = useSettings();
  const { memoryEnabled, ready: memoryFeatureReady } = useMemoryFeature();

  const journalRef = useRef(journal);
  journalRef.current = journal;
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const memoriesRef = useRef(memories);
  memoriesRef.current = memories;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const flagsRef = useRef({ applying: false, ready: false });
  const applyGenRef = useRef(0);
  const prevRouteRef = useRef<Route | null>(null);
  const paneKeyRef = useRef(chat.state.paneKey);
  const initialUiRouteRef = useRef<Route | null>(null);
  const pendingMemoryRouteRef = useRef(false);

  const applyFromHash = useCallback(
    async (gen: number) => {
      const requestedRoute = readRoute();
      if (!memoryFeatureReady && requestedRoute.section === "memories") {
        pendingMemoryRouteRef.current = true;
        return;
      }
      flagsRef.current.applying = true;
      try {
        if (gen !== applyGenRef.current) {
          return;
        }
        const isStale = () => gen !== applyGenRef.current;
        const went = await applyHashRoute(
          journalRef.current,
          chatRef.current,
          memoriesRef.current,
          settingsRef.current,
          isStale,
          memoryEnabled
        );
        // The open entry did not save, so Sage stayed on it. The address goes
        // back to it too, or a reload or an unlock would open the screen it
        // never showed. The entry is read again here, because a new one can
        // get its id from one save before the next save is refused. When a
        // click took over during the save, this holds until that one goes.
        if (!(went || isStale())) {
          replaceRoute(
            routeFromProviders(
              journalRef.current,
              chatRef.current,
              memoriesRef.current,
              settingsRef.current,
              false
            )
          );
        }
      } finally {
        if (gen === applyGenRef.current) {
          flagsRef.current.applying = false;
          flagsRef.current.ready = true;
          setApplied(true);
        }
      }
    },
    [memoryEnabled, memoryFeatureReady]
  );

  useEffect(() => {
    const gen = applyGenRef.current + 1;
    applyGenRef.current = gen;
    applyFromHash(gen).catch(() => undefined);

    const onNav = () => {
      const nextGen = applyGenRef.current + 1;
      applyGenRef.current = nextGen;
      applyFromHash(nextGen).catch(() => undefined);
    };
    // pushState does not fire hashchange; back/forward fires popstate.
    // Hash links and some WebView reloads fire hashchange. Listen to both.
    window.addEventListener("hashchange", onNav);
    window.addEventListener("popstate", onNav);
    return () => {
      applyGenRef.current += 1;
      window.removeEventListener("hashchange", onNav);
      window.removeEventListener("popstate", onNav);
    };
  }, [applyFromHash]);

  const { section, selection } = journal.state;
  const { paneKey, selection: chatSelection } = chat.state;
  const { tab: memoriesTab, topicId: memoriesTopicId } = memories.state;
  const { open: settingsOpen, tab: settingsTab } = settings.state;
  const entryId = selection.kind === "id" ? selection.id : null;
  const chatId = chatSelection.kind === "saved" ? chatSelection.id : null;

  useEffect(() => {
    const route = routeFromState({
      chatId,
      entryId,
      memoriesTab,
      memoriesTopicId,
      section,
      settingsOpen,
      settingsTab,
    });
    const initialRoute = initialUiRouteRef.current;
    if (initialRoute === null) {
      initialUiRouteRef.current = route;
    }
    // biome-ignore lint/suspicious/noUnnecessaryConditions: applyFromHash mutates these refs across async route application
    if (flagsRef.current.applying) {
      return;
    }
    // biome-ignore lint/suspicious/noUnnecessaryConditions: the initial hash effect updates ready before later navigation
    if (!flagsRef.current.ready) {
      if (
        // biome-ignore lint/suspicious/noUnnecessaryConditions: applyFromHash marks a deferred Memories hash here
        pendingMemoryRouteRef.current &&
        initialRoute !== null &&
        navigationOverridesPendingMemoryRoute(
          initialRoute,
          route,
          memoryFeatureReady
        )
      ) {
        pendingMemoryRouteRef.current = false;
        flagsRef.current.ready = true;
        applyGenRef.current += 1;
        prevRouteRef.current = route;
        paneKeyRef.current = paneKey;
        replaceRoute(route);
        setApplied(true);
      }
      return;
    }
    if (hashMatches(route)) {
      prevRouteRef.current = route;
      paneKeyRef.current = paneKey;
      return;
    }
    const prev = prevRouteRef.current;
    const paneKeyChanged = paneKeyRef.current !== paneKey;
    prevRouteRef.current = route;
    paneKeyRef.current = paneKey;
    if (shouldReplaceHash(prev, route, paneKeyChanged)) {
      replaceRoute(route);
      return;
    }
    pushRoute(route);
  }, [
    chatId,
    entryId,
    memoryFeatureReady,
    memoriesTab,
    memoriesTopicId,
    paneKey,
    section,
    settingsOpen,
    settingsTab,
  ]);

  return applied;
}

/**
 * The route for what the providers show. With `settingsOpen` false, it is the
 * screen under the Settings dialog.
 */
function routeFromProviders(
  journal: JournalApi,
  chat: ChatApi,
  memories: MemoriesApi,
  settings: SettingsApi,
  settingsOpen: boolean
): Route {
  return routeFromState({
    chatId:
      chat.state.selection.kind === "saved" ? chat.state.selection.id : null,
    entryId:
      journal.state.selection.kind === "id" ? journal.state.selection.id : null,
    memoriesTab: memories.state.tab,
    memoriesTopicId: memories.state.topicId,
    section: journal.state.section,
    settingsOpen,
    settingsTab: settings.state.tab,
  });
}

// Answers false when it did not go, as when the open entry did not save and
// Sage stayed on it. The Journal, Memories, and Chat functions below answer the
// same way.
async function applyHashRoute(
  journal: JournalApi,
  chat: ChatApi,
  memories: MemoriesApi,
  settings: SettingsApi,
  isStale: () => boolean,
  memoryEnabled: boolean
): Promise<boolean> {
  const requestedRoute = readRoute();
  const route = routeForMemoryFeature(requestedRoute, memoryEnabled);
  // An empty hash, the old `#/home`, a disabled Memories route, or another
  // hash that is not a route lands somewhere else. Write where, so the
  // address and the history show the screen.
  if (!hashMatches(route)) {
    replaceRoute(route);
  }
  const current = routeFromProviders(
    journal,
    chat,
    memories,
    settings,
    settings.state.open
  );
  if (routesEqual(route, current)) {
    return true;
  }
  if (route.section === "settings") {
    await applySettingsHash(route, journal, settings, isStale);
    return true;
  }
  // Every other route is a screen, so the Settings dialog over it closes, as
  // when Back leaves Settings.
  if (settings.state.open) {
    settings.actions.setOpen(false);
  }
  const screen = routeFromProviders(journal, chat, memories, settings, false);
  if (routesEqual(route, screen)) {
    return true;
  }
  if (route.section === "journal") {
    return await applyJournalHash(route, journal);
  }
  if (route.section === "memories") {
    return await applyMemoriesHash(route, journal, memories, isStale);
  }
  return await applyChatHash(route, screen, journal, chat, isStale);
}

async function applyJournalHash(
  route: Extract<Route, { section: "journal" }>,
  journal: JournalApi
): Promise<boolean> {
  // `/journal` is a new entry. Back to it from a saved entry starts one.
  if (route.entryId === null) {
    if (journal.state.selection.kind === "draft") {
      await journal.actions.showJournal();
      return true;
    }
    return await journal.actions.startDraft();
  }
  return await journal.actions.select(route.entryId);
}

async function applyMemoriesHash(
  route: Extract<Route, { section: "memories" }>,
  journal: JournalApi,
  memories: MemoriesApi,
  isStale: () => boolean
): Promise<boolean> {
  if (journal.state.section !== "memories") {
    if (!(await journal.actions.showMemories())) {
      return false;
    }
    if (isStale()) {
      return true;
    }
  }
  memories.actions.show(route.tab, route.topicId);
  return true;
}

// Settings opens over the screen already showing. A launch on a settings
// hash finds it over a new chat.
async function applySettingsHash(
  route: Extract<Route, { section: "settings" }>,
  journal: JournalApi,
  settings: SettingsApi,
  isStale: () => boolean
): Promise<void> {
  if (!settings.state.open) {
    await journal.actions.showSettings();
    if (isStale()) {
      return;
    }
  }
  settings.actions.setTab(route.tab);
}

async function applyChatHash(
  route: Extract<Route, { section: "chat" }>,
  current: Route,
  journal: JournalApi,
  chat: ChatApi,
  isStale: () => boolean
): Promise<boolean> {
  const { selection } = chat.state;
  const plan = planChatRoute(route.chat, {
    onChat: current.section === "chat",
    selection:
      selection.kind === "saved"
        ? { id: selection.id, kind: "saved" }
        : { kind: "new" },
  });
  if (plan.showChat) {
    if (!(await journal.actions.showChat())) {
      return false;
    }
    if (isStale()) {
      return true;
    }
  }
  if (plan.afterShow === "keep") {
    return true;
  }
  if (plan.afterShow === "new-chat") {
    chat.actions.newChat();
    return true;
  }
  chat.actions.openConversation(plan.afterShow.open);
  return true;
}

function shouldReplaceHash(
  prev: Route | null,
  route: Route,
  paneKeyChanged: boolean
): boolean {
  if (window.location.hash.length === 0) {
    return true;
  }
  if (isNewEntrySaved(prev, route)) {
    return true;
  }
  return !paneKeyChanged && isNewChatSaved(prev, route);
}
