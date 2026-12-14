import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import type { DictationStatus } from "@/bridge";
import { useSpeechModel } from "@/components/dictation-provider";
import { useModelSettings } from "@/components/model-settings-provider";
import { useOllama } from "@/components/ollama-provider";
import {
  modelOptions,
  SettingsModelSelect,
} from "@/components/settings-model-select";
import {
  actionCellClassName,
  ModelsTable,
  metricCellClassName,
  nameCellClassName,
  sectionHeadingClassName,
} from "@/components/settings-models";
import { SettingsRow } from "@/components/settings-row";
import { SettingsSection } from "@/components/settings-section";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { TableCell, TableRow } from "@/components/ui/table";
import { useModelInfo } from "@/hooks/use-model-info";
import { speechModelPercent } from "@/lib/dictation-session";
import {
  choiceMatches,
  type ModelSettings,
  modelSettingsError,
  tidyModelNames,
} from "@/lib/model-settings";

export function DictationSettings() {
  const {
    state: { settings },
  } = useModelSettings();
  return (
    <SettingsSection
      description="The models that turn your voice into text and tidy it."
      title="Dictation"
    >
      {settings === null ? null : (
        <div className="mt-2">
          <TidyModelRow settings={settings} />
        </div>
      )}
      <SpeechModelSection />
    </SettingsSection>
  );
}

/**
 * The model Tidy cleans dictated text with. Tidy never thinks, so the list
 * holds only models that can answer without thinking.
 */
function TidyModelRow({ settings }: { settings: ModelSettings }) {
  const info = useModelInfo();
  const {
    state: { models },
  } = useOllama();
  const {
    actions: { save },
  } = useModelSettings();
  const [busy, setBusy] = useState(false);
  const choice = settings.tidyModel;
  const names = useMemo(
    () => (info.kind === "ready" ? tidyModelNames(info.models) : []),
    [info]
  );
  const value =
    names.find((name) => choiceMatches(choice, name)) ?? choice.name;
  const options = useMemo(() => modelOptions(names, value), [names, value]);

  const handleChange = useCallback(
    (name: string) => {
      setBusy(true);
      save({ tidyModel: name })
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
        models.kind === "down"
          ? "Start local AI to see your models."
          : "Cleans up dictated text when you choose Tidy. Only models that can answer without thinking show here."
      }
      title="Tidy model"
    >
      <SettingsModelSelect
        disabled={busy || info.kind !== "ready"}
        label="Tidy model"
        onChange={handleChange}
        options={options}
        value={value}
      />
    </SettingsRow>
  );
}

/**
 * The speech model dictation uses. macOS keeps it, and Sage asks for it. It is
 * not an Ollama model, so it has its own section and its own download.
 */
function SpeechModelSection() {
  const {
    actions: { downloadModel, refreshStatus },
    status,
  } = useSpeechModel();

  // Read it when the page opens, so a download that ran meanwhile shows.
  useEffect(() => {
    refreshStatus().catch(() => undefined);
  }, [refreshStatus]);

  const handleDownload = useCallback(() => {
    downloadModel({ announce: false }).catch(() => undefined);
  }, [downloadModel]);

  if (status === null) {
    return null;
  }
  const unavailable = speechUnavailableMessage(status);
  return (
    <>
      <h2 className={sectionHeadingClassName}>Speech</h2>
      <p className="text-muted-foreground mt-0.5 text-xs">
        {unavailable ?? "Dictation turns your voice into text on this Mac."}
      </p>
      {unavailable === null ? (
        <ModelsTable caption="Speech model">
          <TableRow
            aria-busy={
              status.model.state === "downloading" ||
              status.model.state === "checking"
            }
            className="hover:bg-transparent"
          >
            <TableCell className={nameCellClassName}>Speech model</TableCell>
            <TableCell className={metricCellClassName}>
              <SpeechModelState model={status.model} />
            </TableCell>
            <TableCell className={actionCellClassName}>
              {status.model.state === "missing" ||
              status.model.state === "failed" ? (
                <Button onClick={handleDownload} size="sm" variant="secondary">
                  {status.model.state === "failed" ? "Try again" : "Download"}
                </Button>
              ) : null}
            </TableCell>
          </TableRow>
        </ModelsTable>
      ) : null}
      {status.available && status.model.state === "failed" ? (
        <p className="text-destructive mt-2 text-xs">
          {status.model.message ?? "Could not download the speech model."}
        </p>
      ) : null}
    </>
  );
}

function speechUnavailableMessage(status: DictationStatus): string | null {
  if (status.available) {
    return null;
  }
  switch (status.reason) {
    case "unsupported_os":
      return "Dictation needs macOS 26 or later.";
    case "no_english":
      return "Dictation isn't available in English on this Mac.";
    default:
      return "Sage's dictation files are missing. Reinstall Sage.";
  }
}

function SpeechModelState({ model }: { model: DictationStatus["model"] }) {
  if (model.state === "checking") {
    return (
      <span
        aria-live="polite"
        className="inline-flex items-center gap-1.5 whitespace-nowrap"
      >
        <Spinner aria-hidden />
        Checking
      </span>
    );
  }
  if (model.state === "downloading") {
    const percent = speechModelPercent(model.fraction);
    return (
      <span
        aria-live="polite"
        className="inline-flex items-center gap-1.5 whitespace-nowrap"
      >
        <Spinner aria-hidden />
        {percent === null ? "Downloading" : `Downloading (${percent})`}
      </span>
    );
  }
  if (model.state === "failed") {
    return <span className="text-destructive">Download failed</span>;
  }
  return <>{model.state === "installed" ? "Installed" : "Not downloaded"}</>;
}
