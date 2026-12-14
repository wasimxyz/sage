import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";

import { useJournalActions } from "@/components/journal-context";
import { useModelDownloads } from "@/components/model-downloads-provider";
import { useModelSettings } from "@/components/model-settings-provider";
import { OllamaStartNotice } from "@/components/ollama-notice";
import { useOllama } from "@/components/ollama-provider";
import {
  type ModelOption,
  modelOptions,
  SettingsModelSelect,
} from "@/components/settings-model-select";
import { SettingsRow } from "@/components/settings-row";
import { SettingsSection } from "@/components/settings-section";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogActions,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useModelInfo } from "@/hooks/use-model-info";
import { modelDisplayName } from "@/lib/model-names";
import {
  choiceMatches,
  type ModelSettings,
  modelSettingsError,
  pulledModelOf,
  summaryModelNames,
} from "@/lib/model-settings";

export function DreamSettings() {
  const {
    actions: { startOllama },
    state: { models, ollamaStart },
  } = useOllama();
  const {
    state: { settings },
  } = useModelSettings();
  return (
    <SettingsSection
      description="The models Dream uses to summarize your journal and chats, and to find them in a search."
      title="Dream"
    >
      {models.kind === "down" ? (
        <div className="mt-4">
          <OllamaStartNotice
            description="Start local AI to see your models."
            onStart={startOllama}
            start={ollamaStart}
          />
        </div>
      ) : null}
      {settings === null ? null : (
        <div className="mt-2 divide-y">
          <SummaryModelRow settings={settings} />
          <EmbedModelRow settings={settings} />
        </div>
      )}
    </SettingsSection>
  );
}

function SummaryModelRow({ settings }: { settings: ModelSettings }) {
  const info = useModelInfo();
  const {
    actions: { save },
  } = useModelSettings();
  const [busy, setBusy] = useState(false);
  const choice = settings.summaryModel;
  const names = useMemo(
    () => (info.kind === "ready" ? summaryModelNames(info.models) : []),
    [info]
  );
  // The default matches by its start, so the picker shows the pulled tag it
  // matches.
  const value =
    names.find((name) => choiceMatches(choice, name)) ?? choice.name;
  const options = useMemo(() => modelOptions(names, value), [names, value]);
  const fromEnv = choice.source === "env";

  const handleChange = useCallback(
    (name: string) => {
      setBusy(true);
      save({ summaryModel: name })
        .catch((error: unknown) => {
          toast.error(modelSettingsError(error, "Could not save the model."));
        })
        .finally(() => setBusy(false));
    },
    [save]
  );

  return (
    <SettingsRow
      description={
        fromEnv
          ? "SAGE_SUMMARY_MODEL sets this model."
          : "Writes each summary, and the lines on topic pages and About you. Dream thinks first when the model can."
      }
      title="Summary model"
    >
      <SettingsModelSelect
        disabled={busy || fromEnv || info.kind !== "ready"}
        label="Summary model"
        onChange={handleChange}
        options={options}
        value={value}
      />
    </SettingsRow>
  );
}

function EmbedModelRow({ settings }: { settings: ModelSettings }) {
  const info = useModelInfo();
  const {
    actions: { switchEmbedModel },
  } = useModelSettings();
  const { runStaleEmbeddingPass } = useJournalActions();
  const {
    actions: { start },
    state: { pull },
  } = useModelDownloads();
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const choice = settings.embedModel;
  const fromEnv = choice.source === "env";
  const pulled = useMemo(
    () => (info.kind === "ready" ? info.models.map((model) => model.name) : []),
    [info]
  );

  // Each listed model, and whether it is downloaded. One that isn't can't be
  // picked until it is.
  const options = useMemo<ModelOption[]>(() => {
    if (fromEnv) {
      return [{ label: modelDisplayName(choice.name), value: choice.name }];
    }
    return settings.embedModels.map((entry) => {
      const { family, tag } = entry;
      const missing = pulledModelOf(entry, pulled) === null;
      return {
        disabled: missing && family !== choice.name,
        label: missing
          ? `${modelDisplayName(tag)} (not downloaded)`
          : modelDisplayName(tag),
        value: family,
      };
    });
  }, [choice.name, fromEnv, pulled, settings.embedModels]);

  const missingTag = useMemo(() => {
    if (fromEnv || info.kind !== "ready") {
      return null;
    }
    // The chosen model first, since search needs it, then the first other one.
    const missing = settings.embedModels.filter(
      (entry) => pulledModelOf(entry, pulled) === null
    );
    const listed =
      missing.find(({ family }) => family === choice.name) ?? missing[0];
    return listed?.tag ?? null;
  }, [choice.name, fromEnv, info.kind, pulled, settings.embedModels]);
  const downloading = pull?.active === true && pull.model === missingTag;

  const handleChange = useCallback((family: string) => {
    setPending(family);
  }, []);

  const handleOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setPending(null);
    }
  }, []);

  const handleConfirm = useCallback(() => {
    if (pending === null) {
      return;
    }
    const family = pending;
    setPending(null);
    setBusy(true);
    switchEmbedModel(family)
      .then(async () => {
        const rebuilt = await runStaleEmbeddingPass();
        toast.info(
          rebuilt
            ? "Search is being built again with the new model."
            : "Search will be built again when local AI is available."
        );
      })
      .catch((error: unknown) => {
        toast.error(modelSettingsError(error, "Could not switch the model."));
      })
      .finally(() => setBusy(false));
  }, [pending, runStaleEmbeddingPass, switchEmbedModel]);

  const handleDownload = useCallback(() => {
    if (missingTag === null) {
      return;
    }
    start(missingTag).catch(() => {
      toast.error("Could not start the download.");
    });
  }, [missingTag, start]);

  const pendingTag =
    settings.embedModels.find(({ family }) => family === pending)?.tag ?? "";

  return (
    <>
      <SettingsRow
        description={
          fromEnv
            ? "SAGE_EMBED_MODEL sets this model."
            : "Lets search find entries, chats, and memories by meaning."
        }
        title="Embedding model"
      >
        <div className="flex items-center gap-2">
          {missingTag === null ? null : (
            <Button
              disabled={pull?.active === true}
              onClick={handleDownload}
              size="sm"
              variant="secondary"
            >
              {downloading ? <Spinner data-icon="inline-start" /> : null}
              {downloading
                ? "Downloading"
                : `Download ${modelDisplayName(missingTag)}`}
            </Button>
          )}
          <SettingsModelSelect
            disabled={busy || fromEnv || info.kind !== "ready"}
            label="Embedding model"
            onChange={handleChange}
            options={options}
            value={choice.name}
          />
        </div>
      </SettingsRow>
      <Dialog onOpenChange={handleOpenChange} open={pending !== null}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Switch to {modelDisplayName(pendingTag)}?</DialogTitle>
            <DialogDescription>
              Sage clears the search index and builds it again with the new
              model. Until it finishes, search finds less. Your entries, chats,
              summaries, and memories stay.
            </DialogDescription>
          </DialogHeader>
          <DialogActions>
            <DialogClose render={<Button variant="secondary" />}>
              Cancel
            </DialogClose>
            <Button onClick={handleConfirm}>Switch</Button>
          </DialogActions>
        </DialogContent>
      </Dialog>
    </>
  );
}
