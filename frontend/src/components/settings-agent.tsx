import {
  type ChangeEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";

import { getAgentInstructions, saveAgentInstructions } from "@/bridge";
import { useModelSettings } from "@/components/model-settings-provider";
import { useOllama } from "@/components/ollama-provider";
import {
  type ModelOption,
  modelOptions,
  SettingsModelSelect,
} from "@/components/settings-model-select";
import { SettingsRow } from "@/components/settings-row";
import {
  SettingsSection,
  settingsFieldClassName,
} from "@/components/settings-section";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { CONTEXT_LENGTHS, formatContextLength } from "@/lib/chat/model-prefs";
import {
  chatDefaults,
  fallbackChatModel,
  type ModelSettingsPatch,
  modelSettingsError,
} from "@/lib/model-settings";
import { cn } from "@/lib/utils";

const maxUserBytes = 8 * 1024;
const encoder = new TextEncoder();

export function AgentSettings() {
  const [builtin, setBuiltin] = useState("");
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAgentInstructions()
      .then((data) => {
        if (cancelled) {
          return;
        }
        setBuiltin(data.builtin);
        setDraft(data.user);
        setSaved(data.user);
        setError(null);
        setReady(true);
      })
      .catch((loadError: unknown) => {
        if (cancelled) {
          return;
        }
        toast.error(loadErrorMessage(loadError));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const dirty = ready && draft !== saved;
  const handleDraftChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      setDraft(event.target.value);
      setError(null);
    },
    []
  );

  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      if (busy || !dirty) {
        return;
      }
      if (encoder.encode(draft).byteLength > maxUserBytes) {
        setError("Keep this under 8 KB.");
        return;
      }
      setBusy(true);
      setError(null);
      saveAgentInstructions(draft)
        .then(() => {
          setSaved(draft);
          toast.success("Instructions saved.");
        })
        .catch((saveError: unknown) => {
          setError(saveErrorMessage(saveError));
        })
        .finally(() => setBusy(false));
    },
    [busy, dirty, draft]
  );

  return (
    <SettingsSection
      description="What new chats start with, and extra instructions for Chat."
      title="Agent"
    >
      <ChatDefaultRows />
      <form onSubmit={handleSubmit}>
        <FieldGroup className="mt-4">
          <Field>
            <FieldLabel htmlFor="settings-agent-builtin">
              Built-in instructions
            </FieldLabel>
            <Textarea
              className={cn("min-h-40", settingsFieldClassName)}
              id="settings-agent-builtin"
              readOnly
              value={builtin}
            />
          </Field>
          <Field data-invalid={error ? true : undefined}>
            <FieldLabel htmlFor="settings-agent-user">
              Your instructions
            </FieldLabel>
            <FieldDescription>
              Added after the built-in instructions.
            </FieldDescription>
            <Textarea
              aria-invalid={error ? true : undefined}
              className={cn("min-h-32", settingsFieldClassName)}
              disabled={!ready}
              id="settings-agent-user"
              onChange={handleDraftChange}
              value={draft}
            />
            <FieldError>{error}</FieldError>
          </Field>
        </FieldGroup>
        <div className="mt-4 flex justify-end">
          <Button disabled={busy || !dirty} type="submit">
            {busy ? <Spinner data-icon="inline-start" /> : null}
            Save
          </Button>
        </div>
      </form>
    </SettingsSection>
  );
}

const contextLengthOptions: ModelOption[] = CONTEXT_LENGTHS.map((tokens) => ({
  label: formatContextLength(tokens),
  value: String(tokens),
}));

/**
 * The model, Thinking, and context length every new chat starts with. A
 * change in a chat changes only that chat.
 */
function ChatDefaultRows() {
  const {
    actions: { save },
    state: { settings },
  } = useModelSettings();
  const {
    state: { models },
  } = useOllama();
  const [busy, setBusy] = useState(false);
  const names = models.kind === "ready" ? models.names : [];
  const defaults = chatDefaults(settings);
  const model =
    defaults.model.length > 0 ? defaults.model : fallbackChatModel(names);
  const options = useMemo(() => modelOptions(names, model), [model, names]);

  const saveDefault = useCallback(
    (patch: ModelSettingsPatch) => {
      setBusy(true);
      save(patch)
        .catch((error: unknown) => {
          toast.error(modelSettingsError(error, "Could not save the default."));
        })
        .finally(() => setBusy(false));
    },
    [save]
  );
  const handleModelChange = useCallback(
    (name: string) => saveDefault({ chatModel: name }),
    [saveDefault]
  );
  const handleThinkingChange = useCallback(
    (checked: boolean) => saveDefault({ chatThinking: checked }),
    [saveDefault]
  );
  const handleContextLengthChange = useCallback(
    (value: string) => saveDefault({ chatContextLength: Number(value) }),
    [saveDefault]
  );

  const disabled = busy || settings === null;
  return (
    <div className="mt-2 divide-y border-b">
      <SettingsRow description="New chats start with this model." title="Model">
        <SettingsModelSelect
          disabled={disabled || models.kind !== "ready"}
          label="Model"
          onChange={handleModelChange}
          options={options}
          value={model}
        />
      </SettingsRow>
      <SettingsRow
        description="New chats think before they answer, when the model can."
        title="Thinking"
      >
        <Switch
          aria-label="Thinking"
          checked={defaults.thinking}
          disabled={disabled}
          onCheckedChange={handleThinkingChange}
        />
      </SettingsRow>
      <SettingsRow
        description="How much of a new chat the model reads at once. A chat keeps its length after the first message."
        title="Context length"
      >
        <SettingsModelSelect
          disabled={disabled}
          label="Context length"
          onChange={handleContextLengthChange}
          options={contextLengthOptions}
          value={String(defaults.contextLength)}
        />
      </SettingsRow>
    </div>
  );
}

function loadErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("Locked")) {
    return "Unlock the app first.";
  }
  if (message.includes("Securing")) {
    return "Wait until Sage finishes securing your journal.";
  }
  return message.length > 0 ? message : "Could not load instructions.";
}

function saveErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("Locked")) {
    return "Unlock the app first.";
  }
  if (message.includes("Securing")) {
    return "Wait until Sage finishes securing your journal.";
  }
  if (message.includes("TooLarge")) {
    return "Keep this under 8 KB.";
  }
  return message.length > 0 ? message : "Could not save instructions.";
}
