import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import {
  getModelSettings,
  hasNativeBridge,
  saveModelSettings,
  switchEmbedModel,
  waitForNativeBridge,
} from "@/bridge";
import {
  clearLegacyChatPrefs,
  loadLegacyChatPrefs,
} from "@/lib/chat/model-prefs";
import {
  legacyChatDefaults,
  type ModelSettings,
  type ModelSettingsPatch,
} from "@/lib/model-settings";

interface ModelSettingsState {
  /** Null until the core answers. */
  settings: ModelSettings | null;
}

interface ModelSettingsActions {
  refresh: () => Promise<void>;
  /** Saves the fields `patch` names. Throws what the core refused. */
  save: (patch: ModelSettingsPatch) => Promise<void>;
  /** Switches Dream's embedding model. Throws what the core refused. */
  switchEmbedModel: (family: string) => Promise<void>;
}

interface ModelSettingsContextValue {
  actions: ModelSettingsActions;
  meta: Record<string, never>;
  state: ModelSettingsState;
}

const ModelSettingsContext = createContext<ModelSettingsContextValue | null>(
  null
);
const emptyMeta = {};

export function useModelSettings(): ModelSettingsContextValue {
  const value = use(ModelSettingsContext);
  if (!value) {
    throw new Error("ModelSettingsProvider is missing.");
  }
  return value;
}

/**
 * The model choices from Settings › Agent, Dream, and Dictation, which the
 * core keeps. Chat reads its new-chat defaults here, and the Settings panes
 * save through it, so both see a change at once. It mounts after unlock, so
 * the first read happens then.
 */
export function ModelSettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<ModelSettings | null>(null);

  const refresh = useCallback(async () => {
    if (!((await waitForNativeBridge()) && hasNativeBridge())) {
      return;
    }
    let loaded = await getModelSettings();
    // Older versions kept Chat's last pick in local storage. It becomes the
    // Agent defaults once, unless Settings already has one.
    const legacy = loadLegacyChatPrefs();
    const patch = legacyChatDefaults(loaded, legacy);
    if (patch !== null) {
      loaded = await saveModelSettings(patch);
    }
    if (legacy !== null) {
      clearLegacyChatPrefs();
    }
    setSettings(loaded);
  }, []);

  useEffect(() => {
    refresh().catch(() => undefined);
  }, [refresh]);

  const save = useCallback(async (patch: ModelSettingsPatch) => {
    setSettings(await saveModelSettings(patch));
  }, []);

  const switchEmbed = useCallback(async (family: string) => {
    setSettings(await switchEmbedModel(family));
  }, []);

  const value = useMemo<ModelSettingsContextValue>(
    () => ({
      actions: { refresh, save, switchEmbedModel: switchEmbed },
      meta: emptyMeta,
      state: { settings },
    }),
    [refresh, save, settings, switchEmbed]
  );

  return <ModelSettingsContext value={value}>{children}</ModelSettingsContext>;
}
