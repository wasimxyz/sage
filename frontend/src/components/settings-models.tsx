import {
  type ComponentProps,
  type ReactNode,
  Suspense,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

import {
  type DictationStatus,
  deleteOllamaModel,
  getOllamaStatus,
  getSystemHardware,
  listOllamaModels,
  type OllamaPullProgress,
  type SystemHardware,
} from "@/bridge";
import { useChat } from "@/components/chat-provider";
import { useSpeechModel } from "@/components/dictation-provider";
import { Hint } from "@/components/hint";
import { useModelDownloads } from "@/components/model-downloads-provider";
import { OllamaStartNotice } from "@/components/ollama-notice";
import { SettingsSection } from "@/components/settings-section";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogActions,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableRow,
} from "@/components/ui/table";
import { speechModelPercent } from "@/lib/dictation-session";
import { modelDisplayName } from "@/lib/model-names";
import {
  compareScoresDescending,
  findCanirunModelId,
  findInstalledName,
  isSageModel,
  type RecommendedModel,
  recommendModels,
} from "@/lib/models";
import { cn } from "@/lib/utils";

const canirunUrl = "https://www.canirun.ai";
const canirunLinkClassName =
  "underline underline-offset-2 hover:text-foreground";
// A tag with no spaces, like an `hf.co/…` path, wraps instead of widening the
// table past its card.
const nameCellClassName =
  "wrap-anywhere whitespace-normal py-3 pl-4 font-medium";
const actionCellClassName = "w-px py-3 pr-4 text-right";
const metricCellClassName =
  "w-px py-3 text-right text-muted-foreground tabular-nums";
const sectionHeadingClassName =
  "mt-6 font-medium text-muted-foreground text-sm";
const skeletonRows = [0, 1, 2, 3, 4, 5, 6, 7];

interface ModelRow {
  downloading: boolean;
  href: string | null;
  installedName: string | null;
  name: string;
  ollamaTag: string;
  progress: OllamaPullProgress | null;
  score: string;
  scoreValue: number | null;
  size: string;
  tokensPerSecond: string;
}

interface ModelsOpenState {
  hardware: SystemHardware | null;
  installed: string[];
  installedStats: RecommendedModel[];
  ollamaRunning: boolean;
  recommendations: RecommendedModel[];
}

function ModelsSettingsFallback() {
  return (
    <div aria-busy="true" role="status">
      <h2 className={sectionHeadingClassName}>Installed</h2>
      <ModelsSkeletonTable />
      <h2 className={sectionHeadingClassName}>Recommended</h2>
      <Skeleton className="mt-0.5 h-3 w-80" />
      <ModelsSkeletonTable />
    </div>
  );
}

function ModelsSkeletonTable() {
  return (
    <ModelsCard>
      <Table>
        <TableBody>
          {skeletonRows.map((row) => (
            <TableRow className="hover:bg-transparent" key={row}>
              <TableCell className="py-3 pl-4">
                <Skeleton className="h-4 w-44" />
              </TableCell>
              <TableCell className={metricCellClassName}>
                <Skeleton className="ml-auto h-4 w-12" />
              </TableCell>
              <TableCell className={metricCellClassName}>
                <Skeleton className="ml-auto h-4 w-20" />
              </TableCell>
              <TableCell className={metricCellClassName}>
                <Skeleton className="ml-auto h-4 w-16" />
              </TableCell>
              <TableCell className={actionCellClassName}>
                <Skeleton className="ml-auto h-8 w-20" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </ModelsCard>
  );
}

/** One rounded card per model list. The rows carry their own padding. */
function ModelsCard({ children }: { children: ReactNode }) {
  return <Card className="mt-3 gap-0 py-0">{children}</Card>;
}

const modelsSettingsFallback = <ModelsSettingsFallback />;

export function ModelsSettings() {
  const [dataPromise] = useState(loadModelsOpenState);
  return (
    <SettingsSection
      description="Download and manage the models local AI uses on this Mac."
      title="Models"
    >
      <Suspense fallback={modelsSettingsFallback}>
        <ModelsSettingsBody dataPromise={dataPromise} />
      </Suspense>
    </SettingsSection>
  );
}

function ModelsSettingsBody({
  dataPromise,
}: {
  dataPromise: Promise<ModelsOpenState>;
}) {
  const initial = use(dataPromise);
  const { hardware, installedStats, recommendations } = initial;
  const {
    actions: { startOllama },
    state: { models, ollamaStart },
  } = useChat();
  // Chat polls Ollama's status, so a start from here or from Chat lands live.
  const ollamaRunning =
    models.kind === "loading" ? initial.ollamaRunning : models.kind !== "down";
  const {
    actions: { cancel, start },
    state: { completed, pull },
  } = useModelDownloads();
  const [installed, setInstalled] = useState(initial.installed);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const refreshInstalled = useCallback(async () => {
    const names = await listOllamaModels();
    setInstalled(names);
  }, []);

  // The list loaded while Ollama was down is empty, so reload it once Ollama
  // comes up.
  const wasRunning = useRef(ollamaRunning);
  useEffect(() => {
    if (ollamaRunning && !wasRunning.current) {
      refreshInstalled().catch(() => undefined);
    }
    wasRunning.current = ollamaRunning;
  }, [ollamaRunning, refreshInstalled]);

  // The provider polls the download and reports how it ended. A finished
  // download means a new model to list.
  const seenCompleted = useRef(completed);
  useEffect(() => {
    if (completed === seenCompleted.current) {
      return;
    }
    seenCompleted.current = completed;
    refreshInstalled().catch(() => undefined);
  }, [completed, refreshInstalled]);

  const catalogRows = useMemo(
    () => [...installedStats, ...recommendations],
    [installedStats, recommendations]
  );

  const installedRows = useMemo(
    () =>
      installed
        .map((name) => toInstalledRow(name, catalogRows))
        .sort((a, b) => compareScoresDescending(a.scoreValue, b.scoreValue)),
    [catalogRows, installed]
  );

  const recommendedRows = useMemo(
    () =>
      recommendations
        .filter((row) => findInstalledName(row.ollamaTag, installed) === null)
        .map((row) => toRecommendedRow(row, pull)),
    [installed, pull, recommendations]
  );

  const handleDownload = useCallback(
    async (tag: string) => {
      try {
        await start(tag);
      } catch (error: unknown) {
        toast.error(ollamaActionError(error, "Could not start the download."));
      }
    },
    [start]
  );

  const handleCancel = useCallback(async () => {
    try {
      await cancel();
    } catch (error: unknown) {
      toast.error(ollamaActionError(error, "Could not cancel the download."));
    }
  }, [cancel]);

  const handleDeleteClick = useCallback((name: string) => {
    setPendingDelete(name);
  }, []);

  const handleDeleteOpenChange = useCallback((nextOpen: boolean) => {
    if (!nextOpen) {
      setPendingDelete(null);
    }
  }, []);

  const handleConfirmDelete = useCallback(() => {
    if (!pendingDelete) {
      return;
    }
    const name = pendingDelete;
    setPendingDelete(null);
    deleteOllamaModel(name)
      .then(async () => {
        toast.success(`Removed ${name}.`);
        await refreshInstalled();
      })
      .catch((error: unknown) => {
        toast.error(ollamaActionError(error, "Could not delete the model."));
      });
  }, [pendingDelete, refreshInstalled]);

  const subtitle = hardware
    ? `These models run best on your ${hardware.chipName} with ${hardware.ramGb} GB RAM.`
    : "Download recommended models for this Mac.";

  return (
    <>
      {ollamaRunning ? null : (
        <div className="mt-4">
          <OllamaStartNotice
            description="Start local AI to download or delete models."
            onStart={startOllama}
            start={ollamaStart}
          />
        </div>
      )}
      <SpeechModelSection />
      {installedRows.length > 0 ? (
        <>
          <h2 className={sectionHeadingClassName}>Installed</h2>
          <ModelsTable caption="Installed models">
            {installedRows.map((row) => (
              <ModelTableRow key={row.installedName ?? row.ollamaTag} row={row}>
                <InstalledAction
                  disabled={!ollamaRunning}
                  name={row.installedName ?? row.ollamaTag}
                  onDelete={handleDeleteClick}
                />
              </ModelTableRow>
            ))}
          </ModelsTable>
        </>
      ) : null}
      <h2 className={sectionHeadingClassName}>Recommended</h2>
      <p className="text-muted-foreground mt-0.5 text-xs">{subtitle}</p>
      {recommendedRows.length === 0 &&
      recommendations.length === 0 &&
      hardware !== null ? (
        <p className="text-muted-foreground mt-2 py-4 text-sm">
          No recommended text models scored high enough for this Mac.
        </p>
      ) : null}
      {recommendedRows.length > 0 ? (
        <ModelsTable caption="Recommended models">
          {recommendedRows.map((row) => (
            <ModelTableRow key={row.ollamaTag} row={row}>
              <RecommendedRowAction
                ollamaRunning={ollamaRunning}
                onCancel={handleCancel}
                onDownload={handleDownload}
                pullActive={Boolean(pull?.active)}
                row={row}
              />
            </ModelTableRow>
          ))}
        </ModelsTable>
      ) : null}
      <DeleteModelDialog
        name={pendingDelete}
        onConfirm={handleConfirmDelete}
        onOpenChange={handleDeleteOpenChange}
      />
    </>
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

function ModelsTable({
  caption,
  children,
}: {
  caption: string;
  children: ReactNode;
}) {
  return (
    <ModelsCard>
      <Table>
        <TableCaption className="sr-only">{caption}</TableCaption>
        <TableBody>{children}</TableBody>
      </Table>
    </ModelsCard>
  );
}

function ModelTableRow({
  children,
  row,
}: {
  children: ReactNode;
  row: ModelRow;
}) {
  return (
    <TableRow aria-busy={row.downloading} className="hover:bg-transparent">
      <TableCell className={nameCellClassName}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {/* Hovering the name shows the Ollama tag. */}
          <Hint label={row.installedName ?? row.ollamaTag} side="top">
            {row.href ? (
              <CanirunLink href={row.href}>{row.name}</CanirunLink>
            ) : (
              <span>{row.name}</span>
            )}
          </Hint>
          {row.downloading ? <DownloadStatus progress={row.progress} /> : null}
        </div>
      </TableCell>
      <TableCell className={metricCellClassName}>{row.size}</TableCell>
      <TableCell className={metricCellClassName}>
        {row.tokensPerSecond}
      </TableCell>
      <TableCell className={metricCellClassName}>{row.score}</TableCell>
      <TableCell className={actionCellClassName}>{children}</TableCell>
    </TableRow>
  );
}

function RecommendedRowAction({
  ollamaRunning,
  onCancel,
  onDownload,
  pullActive,
  row,
}: {
  ollamaRunning: boolean;
  onCancel: () => void;
  onDownload: (tag: string) => void;
  pullActive: boolean;
  row: ModelRow;
}) {
  if (row.downloading) {
    return <DownloadingAction onCancel={onCancel} />;
  }
  return (
    <DownloadAction
      disabled={!ollamaRunning || pullActive}
      onDownload={onDownload}
      tag={row.ollamaTag}
    />
  );
}

/** Takes other props, such as the hover handlers of the tooltip around it. */
function CanirunLink({
  children,
  className,
  href,
  ...props
}: ComponentProps<"a"> & { href: string }) {
  return (
    <a
      {...props}
      className={cn(canirunLinkClassName, className)}
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      {children}
    </a>
  );
}

function canirunModelUrl(modelId: string): string {
  return `${canirunUrl}/model/${modelId}/`;
}

function DownloadAction({
  disabled,
  onDownload,
  tag,
}: {
  disabled: boolean;
  onDownload: (tag: string) => void;
  tag: string;
}) {
  const handleClick = useCallback(() => onDownload(tag), [onDownload, tag]);
  return (
    <Button
      disabled={disabled}
      onClick={handleClick}
      size="sm"
      variant="secondary"
    >
      Download
    </Button>
  );
}

function DownloadStatus({ progress }: { progress: OllamaPullProgress | null }) {
  return (
    <span
      aria-live="polite"
      className="text-muted-foreground inline-flex items-center gap-1.5 text-sm font-normal whitespace-nowrap tabular-nums"
    >
      <Spinner aria-hidden />
      {downloadStatusLabel(progress)}
    </span>
  );
}

function DownloadingAction({ onCancel }: { onCancel: () => void }) {
  return (
    <Button onClick={onCancel} size="sm" variant="secondary">
      Cancel
    </Button>
  );
}

function InstalledAction({
  disabled,
  name,
  onDelete,
}: {
  disabled: boolean;
  name: string;
  onDelete: (name: string) => void;
}) {
  const handleClick = useCallback(() => onDelete(name), [name, onDelete]);
  return (
    <Button
      disabled={disabled}
      onClick={handleClick}
      size="sm"
      variant="destructive"
    >
      Delete
    </Button>
  );
}

function DeleteModelDialog({
  name,
  onConfirm,
  onOpenChange,
}: {
  name: string | null;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const sageHint =
    name && isSageModel(name)
      ? " Sage uses this model for summaries or embeddings."
      : "";
  return (
    <Dialog onOpenChange={onOpenChange} open={name !== null}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {name}?</DialogTitle>
          <DialogDescription>
            This removes the model from this Mac, including for other apps that
            use it.{sageHint} Chat conversations that used it stay in Sage.
          </DialogDescription>
        </DialogHeader>
        <DialogActions>
          <DialogClose render={<Button variant="secondary" />}>
            Cancel
          </DialogClose>
          <Button onClick={onConfirm} variant="destructive">
            Delete
          </Button>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

function toRecommendedRow(
  row: RecommendedModel,
  pull: OllamaPullProgress | null
): ModelRow {
  const downloading = Boolean(
    pull?.active && modelPullMatches(pull.model, row.ollamaTag)
  );
  return {
    downloading,
    href: canirunModelUrl(row.modelId),
    installedName: null,
    name: modelDisplayName(row.ollamaTag),
    ollamaTag: row.ollamaTag,
    progress: downloading ? pull : null,
    ...modelStats(row),
  };
}

function toInstalledRow(
  installedName: string,
  catalogRows: readonly RecommendedModel[]
): ModelRow {
  const modelId = findCanirunModelId(installedName);
  const row = modelId
    ? catalogRows.find((item) => item.modelId === modelId)
    : undefined;
  if (row) {
    return {
      downloading: false,
      href: canirunModelUrl(row.modelId),
      installedName,
      name: modelDisplayName(installedName),
      ollamaTag: row.ollamaTag,
      progress: null,
      ...modelStats(row),
    };
  }
  return {
    downloading: false,
    href: modelId ? canirunModelUrl(modelId) : null,
    installedName,
    name: modelDisplayName(installedName),
    ollamaTag: installedName,
    progress: null,
    score: "—",
    scoreValue: null,
    size: "—",
    tokensPerSecond: "—",
  };
}

function modelStats(row: RecommendedModel): {
  score: string;
  scoreValue: number | null;
  size: string;
  tokensPerSecond: string;
} {
  const tokens = row.tokensPerSecond;
  return {
    score: row.score === null ? "—" : `${Math.round(row.score)} / 100`,
    scoreValue: row.score,
    size: `${formatGb(row.vramGb)} GB`,
    tokensPerSecond:
      tokens === null || tokens <= 0 ? "—" : `~${Math.round(tokens)} tok/s`,
  };
}

function modelPullMatches(pullModel: string, tag: string): boolean {
  return findInstalledName(tag, [pullModel]) !== null;
}

function formatGb(value: number): string {
  if (value <= 0) {
    return "—";
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function ollamaActionError(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("DownloadInProgress")) {
    return "A model is already downloading.";
  }
  if (message.includes("Local AI is not running")) {
    return "Local AI is not running.";
  }
  return message.length > 0 ? message : fallback;
}

async function loadModelsOpenState(): Promise<ModelsOpenState> {
  try {
    const [status, hardware, names] = await Promise.all([
      getOllamaStatus(),
      getSystemHardware(),
      listOllamaModels().catch((): string[] => []),
    ]);
    const { installed, recommendations } = recommendModels(hardware, names);
    return {
      hardware,
      installed: names,
      installedStats: installed,
      ollamaRunning: status.running,
      recommendations,
    };
  } catch {
    return {
      hardware: null,
      installed: [],
      installedStats: [],
      ollamaRunning: false,
      recommendations: [],
    };
  }
}

function downloadStatusLabel(progress: OllamaPullProgress | null): string {
  if (!(progress && progress.total > 0)) {
    return "Downloading";
  }
  const pct = Math.min(
    100,
    Math.round((progress.completed / progress.total) * 100)
  );
  return `Downloading (${pct}%)`;
}
