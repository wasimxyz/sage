import { type Editor, useTiptap, useTiptapState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  BoldIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ItalicIcon,
  ListIcon,
  ListOrderedIcon,
  PilcrowIcon,
  SparklesIcon,
  StrikethroughIcon,
  TextQuoteIcon,
} from "lucide-react";
import { type ComponentProps, useCallback } from "react";
import { Hint } from "@/components/hint";
import { panelIconHoverClass } from "@/components/panel-icon-button";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useTidy } from "@/hooks/use-tidy";
import {
  type DictationEditorView,
  readDictationView,
  sameDictationView,
} from "@/lib/dictation-plugin";
import { shortcuts } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

const markNames = ["bold", "italic", "strike"] as const;
const idleFormatting: FormattingState = {
  block: "paragraph",
  bold: false,
  italic: false,
  strike: false,
};

type MarkName = (typeof markNames)[number];
type BlockName =
  | "paragraph"
  | "h1"
  | "h2"
  | "h3"
  | "quote"
  | "bullet"
  | "ordered";

interface FormattingState {
  block: BlockName;
  bold: boolean;
  italic: boolean;
  strike: boolean;
}

function readBlock(editor: Editor): BlockName {
  if (editor.isActive("heading", { level: 1 })) {
    return "h1";
  }
  if (editor.isActive("heading", { level: 2 })) {
    return "h2";
  }
  if (editor.isActive("heading", { level: 3 })) {
    return "h3";
  }
  if (editor.isActive("blockquote")) {
    return "quote";
  }
  if (editor.isActive("bulletList")) {
    return "bullet";
  }
  if (editor.isActive("orderedList")) {
    return "ordered";
  }
  return "paragraph";
}

function readFormatting(editor: Editor | null): FormattingState {
  if (!editor || editor.isDestroyed) {
    return idleFormatting;
  }
  return {
    block: readBlock(editor),
    bold: editor.isActive("bold"),
    italic: editor.isActive("italic"),
    strike: editor.isActive("strike"),
  };
}

function sameFormatting(
  current: FormattingState,
  previous: FormattingState | null
): boolean {
  return (
    previous !== null &&
    current.bold === previous.bold &&
    current.italic === previous.italic &&
    current.strike === previous.strike &&
    current.block === previous.block
  );
}

function applyBlock(editor: Editor, block: BlockName) {
  const chain = editor.chain().focus();
  if (block === "paragraph") {
    if (editor.isActive("bulletList")) {
      chain.toggleBulletList().run();
      return;
    }
    if (editor.isActive("orderedList")) {
      chain.toggleOrderedList().run();
      return;
    }
    if (editor.isActive("blockquote")) {
      chain.toggleBlockquote().run();
      return;
    }
    chain.setParagraph().run();
    return;
  }
  if (block === "h1") {
    chain.toggleHeading({ level: 1 }).run();
    return;
  }
  if (block === "h2") {
    chain.toggleHeading({ level: 2 }).run();
    return;
  }
  if (block === "h3") {
    chain.toggleHeading({ level: 3 }).run();
    return;
  }
  if (block === "quote") {
    chain.toggleBlockquote().run();
    return;
  }
  if (block === "bullet") {
    chain.toggleBulletList().run();
    return;
  }
  chain.toggleOrderedList().run();
}

function appendMenuToBody() {
  return document.body;
}

function applyMark(editor: Editor, mark: MarkName) {
  const chain = editor.chain().focus();
  if (mark === "bold") {
    chain.toggleBold().run();
    return;
  }
  if (mark === "italic") {
    chain.toggleItalic().run();
    return;
  }
  chain.toggleStrike().run();
}

// Same hover as the editor's header buttons. A toggle that is on sits a
// step darker, hovered or not.
function FormatToggle({
  "aria-label": label,
  className,
  shortcut,
  ...props
}: ComponentProps<typeof ToggleGroupItem> & {
  "aria-label": string;
  shortcut: string;
}) {
  return (
    <Hint label={label} shortcut={shortcut}>
      <ToggleGroupItem
        aria-label={label}
        className={cn(
          panelIconHoverClass,
          "aria-pressed:bg-foreground/15 aria-pressed:hover:bg-foreground/15",
          className
        )}
        {...props}
      />
    </Hint>
  );
}

function MarkToggles({ formatting }: { formatting: FormattingState }) {
  const { editor } = useTiptap();
  const value = markNames.filter((mark) => formatting[mark]);

  const handleValueChange = useCallback(
    (next: string[]) => {
      const nextSet = new Set(next);
      for (const mark of markNames) {
        if (nextSet.has(mark) !== formatting[mark]) {
          applyMark(editor, mark);
        }
      }
    },
    [editor, formatting]
  );

  return (
    <ToggleGroup
      multiple
      onValueChange={handleValueChange}
      size="sm"
      value={value}
    >
      <FormatToggle aria-label="Bold" shortcut={shortcuts.bold} value="bold">
        <BoldIcon />
      </FormatToggle>
      <FormatToggle
        aria-label="Italic"
        shortcut={shortcuts.italic}
        value="italic"
      >
        <ItalicIcon />
      </FormatToggle>
      <FormatToggle
        aria-label="Strikethrough"
        shortcut={shortcuts.strikethrough}
        value="strike"
      >
        <StrikethroughIcon />
      </FormatToggle>
    </ToggleGroup>
  );
}

function BlockToggles({ formatting }: { formatting: FormattingState }) {
  const { editor } = useTiptap();

  const handleValueChange = useCallback(
    (next: string[]) => {
      const nextBlock = (next[0] as BlockName | undefined) ?? "paragraph";
      applyBlock(editor, nextBlock);
    },
    [editor]
  );

  return (
    <ToggleGroup
      onValueChange={handleValueChange}
      size="sm"
      value={[formatting.block]}
    >
      <FormatToggle
        aria-label="Paragraph"
        shortcut={shortcuts.paragraph}
        value="paragraph"
      >
        <PilcrowIcon />
      </FormatToggle>
      <FormatToggle
        aria-label="Heading 1"
        shortcut={shortcuts.heading1}
        value="h1"
      >
        <Heading1Icon className="size-4" />
      </FormatToggle>
      <FormatToggle
        aria-label="Heading 2"
        shortcut={shortcuts.heading2}
        value="h2"
      >
        <Heading2Icon className="size-4" />
      </FormatToggle>
      <FormatToggle
        aria-label="Heading 3"
        shortcut={shortcuts.heading3}
        value="h3"
      >
        <Heading3Icon className="size-4" />
      </FormatToggle>
      <FormatToggle aria-label="Quote" shortcut={shortcuts.quote} value="quote">
        <TextQuoteIcon />
      </FormatToggle>
      <FormatToggle
        aria-label="Bullet list"
        shortcut={shortcuts.bulletList}
        value="bullet"
      >
        <ListIcon />
      </FormatToggle>
      <FormatToggle
        aria-label="Numbered list"
        shortcut={shortcuts.orderedList}
        value="ordered"
      >
        <ListOrderedIcon />
      </FormatToggle>
    </ToggleGroup>
  );
}

function tidyLabel(view: DictationEditorView): string {
  if (view.tidy === "working") {
    return "Tidying…";
  }
  return view.selectionNeedsPlain
    ? "Tidy only works on plain paragraphs"
    : "Tidy";
}

// A button that is off still takes hover, so its tooltip can say why. A real
// `disabled` button takes no pointer events.
function TidyButton() {
  const { editor } = useTiptap();
  const view = useTiptapState(
    ({ editor: current }) => readDictationView(current.state),
    sameDictationView
  );
  const tidy = useTidy();
  const enabled = view.canTidySelection;

  const handleClick = useCallback(() => {
    if (!enabled || editor.isDestroyed) {
      return;
    }
    const { from, to } = editor.state.selection;
    tidy({ from, to }).catch(() => undefined);
  }, [editor, enabled, tidy]);

  return (
    <Hint label={tidyLabel(view)}>
      <Button
        aria-disabled={!enabled}
        className={cn(
          // Smaller text than other buttons, to suit the compact menu.
          "text-xs",
          panelIconHoverClass,
          !enabled && "cursor-default opacity-50"
        )}
        onClick={handleClick}
        size="sm"
        variant="ghost"
      >
        {view.tidy === "working" ? (
          <Spinner aria-hidden data-icon="inline-start" />
        ) : (
          <SparklesIcon data-icon="inline-start" />
        )}
        Tidy
      </Button>
    </Hint>
  );
}

export function EditorBubbleMenu() {
  const formatting = useTiptapState(
    (state) => readFormatting(state.editor),
    sameFormatting
  );

  return (
    <BubbleMenu
      appendTo={appendMenuToBody}
      className="bg-popover z-50 flex items-center rounded-lg border p-1 shadow-md"
    >
      <MarkToggles formatting={formatting} />
      <Separator className="mx-1 h-6" orientation="vertical" />
      <BlockToggles formatting={formatting} />
      <Separator className="mx-1 h-6" orientation="vertical" />
      <TidyButton />
    </BubbleMenu>
  );
}
