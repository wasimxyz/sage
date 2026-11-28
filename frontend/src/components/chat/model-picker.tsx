import { ChevronDownIcon, LockIcon } from "lucide-react";
import { useCallback, useState } from "react";

import {
  ModelSelector,
  ModelSelectorContent,
  ModelSelectorEmpty,
  ModelSelectorGroup,
  ModelSelectorInput,
  ModelSelectorItem,
  ModelSelectorList,
  ModelSelectorModels,
  ModelSelectorModelsContent,
  ModelSelectorModelsTrigger,
  ModelSelectorName,
  ModelSelectorRow,
  ModelSelectorTrigger,
  modelSelectorRowSize,
} from "@/components/ai-elements/model-selector";
import { PromptInputButton } from "@/components/ai-elements/prompt-input";
import { useChat } from "@/components/chat-provider";
import { Hint } from "@/components/hint";
import { useOnScreenHide } from "@/components/screen-active";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { CONTEXT_LENGTHS, formatContextLength } from "@/lib/chat/model-prefs";
import { modelDisplayName } from "@/lib/model-names";
import { cn } from "@/lib/utils";

const MODEL_PILL_CLASS =
  "h-8 max-w-48 shrink-0 gap-1.5 px-2 text-muted-foreground hover:text-foreground hover:!bg-foreground/6 aria-expanded:!bg-foreground/9";

export function ModelPicker() {
  const {
    state: { agent, models },
  } = useChat();
  if (agent.kind === "down") {
    return <ModelPickerDisabled />;
  }
  if (models.kind === "ready") {
    return <ModelPickerReady names={models.names} />;
  }
  if (models.kind === "loading") {
    return <ModelPickerLoading />;
  }
  return <ModelPickerUnavailable />;
}

function ModelPickerDisabled() {
  const {
    state: { selectedModel },
  } = useChat();
  return (
    <PromptInputButton
      className={MODEL_PILL_CLASS}
      disabled
      size="sm"
      variant="ghost"
    >
      <span className="truncate">
        {selectedModel ? modelDisplayName(selectedModel) : "Model"}
      </span>
      <ChevronDownIcon className="size-3.5 shrink-0 opacity-60" />
    </PromptInputButton>
  );
}

function ModelPickerReady({ names }: { names: string[] }) {
  const {
    actions: { setThinkingEnabled },
    state: { selectedModel, thinkingEnabled },
  } = useChat();
  const [open, setOpen] = useState(false);
  useOnScreenHide(() => {
    setOpen(false);
  });
  return (
    <ModelSelector onOpenChange={setOpen} open={open}>
      <Hint label="Select model">
        <ModelSelectorTrigger
          render={
            <PromptInputButton
              aria-expanded={open}
              aria-label="Select model"
              className={MODEL_PILL_CLASS}
              size="sm"
              variant="ghost"
            />
          }
        >
          <span className="truncate">
            {selectedModel ? modelDisplayName(selectedModel) : "Model"}
          </span>
          <ChevronDownIcon className="size-3.5 shrink-0 opacity-60" />
        </ModelSelectorTrigger>
      </Hint>
      <ModelSelectorContent>
        <ContextLengthMenu onPicked={setOpen} />
        <ModelSelectorRow
          checked={thinkingEnabled}
          onCheckedChange={setThinkingEnabled}
        >
          Thinking
          <Switch
            aria-hidden
            checked={thinkingEnabled}
            className="pointer-events-none after:hidden"
            size="sm"
            tabIndex={-1}
          />
        </ModelSelectorRow>
        <ModelSelectorModels>
          <ModelSelectorModelsTrigger>
            <span className="shrink-0">Model</span>
            <span className="text-muted-foreground min-w-0 flex-1 truncate text-right">
              {selectedModel ? modelDisplayName(selectedModel) : "Choose"}
            </span>
          </ModelSelectorModelsTrigger>
          <ModelSelectorModelsContent>
            <ModelSelectorInput placeholder="Search models" />
            <ModelSelectorList>
              <ModelSelectorEmpty>No models found.</ModelSelectorEmpty>
              <ModelSelectorGroup>
                {names.map((name) => (
                  <ModelCommandItem
                    key={name}
                    name={name}
                    onPicked={setOpen}
                    selected={name === selectedModel}
                  />
                ))}
              </ModelSelectorGroup>
            </ModelSelectorList>
          </ModelSelectorModelsContent>
        </ModelSelectorModels>
      </ModelSelectorContent>
    </ModelSelector>
  );
}

function ContextLengthMenu({
  onPicked,
}: {
  onPicked: (open: boolean) => void;
}) {
  const {
    state: { contextLength, contextLengthLocked },
  } = useChat();
  const label = formatContextLength(contextLength);
  // Once the chat has a message, the row can't open. It keeps the other rows'
  // color and spacing, with a lock where they show a chevron, so its value
  // lines up with the model's.
  if (contextLengthLocked) {
    return (
      <DropdownMenuItem
        aria-disabled
        className={cn("w-full data-disabled:opacity-100", modelSelectorRowSize)}
        disabled
      >
        <span className="shrink-0">Context length</span>
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-right">
          {label}
        </span>
        {/* 12px with 1px each side, so it takes the 14px a chevron does. */}
        <LockIcon aria-hidden className="mx-px size-3" />
      </DropdownMenuItem>
    );
  }
  return (
    <ModelSelectorModels>
      <ModelSelectorModelsTrigger>
        <span className="shrink-0">Context length</span>
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-right">
          {label}
        </span>
      </ModelSelectorModelsTrigger>
      <ModelSelectorModelsContent className="w-36">
        <ModelSelectorList>
          <ModelSelectorGroup>
            {CONTEXT_LENGTHS.map((value) => (
              <ContextLengthCommandItem
                key={value}
                onPicked={onPicked}
                selected={value === contextLength}
                value={value}
              />
            ))}
          </ModelSelectorGroup>
        </ModelSelectorList>
      </ModelSelectorModelsContent>
    </ModelSelectorModels>
  );
}

function ModelPickerLoading() {
  return (
    <PromptInputButton
      className={MODEL_PILL_CLASS}
      disabled
      size="sm"
      variant="ghost"
    >
      <span>Loading models</span>
      <ChevronDownIcon className="size-3.5 shrink-0 opacity-60" />
    </PromptInputButton>
  );
}

function ModelPickerUnavailable() {
  const {
    state: { models },
  } = useChat();
  const hint =
    models.kind === "down"
      ? "Start local AI so Sage can list local models."
      : "No chat models. Download one in Settings › Models.";
  return (
    <Hint label={hint}>
      <PromptInputButton
        className={MODEL_PILL_CLASS}
        disabled
        size="sm"
        variant="ghost"
      >
        <span>No models</span>
        <ChevronDownIcon className="size-3.5 shrink-0 opacity-60" />
      </PromptInputButton>
    </Hint>
  );
}

function ModelCommandItem({
  name,
  onPicked,
  selected,
}: {
  name: string;
  onPicked: (open: boolean) => void;
  selected: boolean;
}) {
  const {
    actions: { selectModel },
  } = useChat();
  const onSelect = useCallback(() => {
    selectModel(name);
    onPicked(false);
  }, [name, onPicked, selectModel]);
  const label = modelDisplayName(name);
  // The search matches the name shown and the Ollama tag, and hovering the
  // row shows the tag.
  return (
    <Hint label={name} side="right">
      <ModelSelectorItem
        data-checked={selected ? "true" : undefined}
        keywords={[label]}
        onSelect={onSelect}
        value={name}
      >
        <ModelSelectorName>{label}</ModelSelectorName>
      </ModelSelectorItem>
    </Hint>
  );
}

function ContextLengthCommandItem({
  onPicked,
  selected,
  value,
}: {
  onPicked: (open: boolean) => void;
  selected: boolean;
  value: number;
}) {
  const {
    actions: { setContextLength },
  } = useChat();
  const onSelect = useCallback(() => {
    setContextLength(value);
    onPicked(false);
  }, [onPicked, setContextLength, value]);
  const label = formatContextLength(value);
  return (
    <ModelSelectorItem
      data-checked={selected ? "true" : undefined}
      onSelect={onSelect}
      value={label}
    >
      <ModelSelectorName>{label}</ModelSelectorName>
    </ModelSelectorItem>
  );
}
