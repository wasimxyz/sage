// The Claude plan side of the cloud stand-in: how a Chat or Dream call for a
// cloud model becomes one `claude -p` call, and how its answer goes back.
//
// `claude -p` keeps every tool off (`--tools ""`), takes one system prompt and
// one user message, and does not stream. So:
//
// - Dream's prompt is the user message, and its format is the answer's schema
//   (`--json-schema`). Dream sends no system prompt, and `claude -p` needs one,
//   so the call gets `PLAN_DREAM_SYSTEM`.
// - Chat's system messages are the system prompt, and the rest of its
//   conversation goes in the user message as a transcript.
// - Chat's tools are described in the system prompt. The model answers with
//   JSON: a reply, the tool calls it wants, or both. The stand-in sends the
//   calls back as Ollama tool calls, Chat runs them, and the next call has
//   their results in its transcript.
// - Thinking cannot be turned off. `think: false` runs at low effort instead.
//
// Nothing here starts `claude`. The stand-in does, through
// `createClaudeCliModel`.

import type { ModelMessage } from "ai";

import type { ClaudeEffort } from "../../evals/lib/schema.ts";

type Json = Record<string, unknown>;

/** The system prompt of a Dream call, which brings none of its own. */
export const PLAN_DREAM_SYSTEM =
  "Do what the user's message asks, and answer with only what it asks for.";

/** Ollama's `think` as an effort. A model's default is to think. */
export function planEffort(think: unknown): ClaudeEffort | undefined {
  return think === false || think === "false" ? "low" : undefined;
}

function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** One tool, as Chat sent it in Ollama's format. */
interface PlanTool {
  description: string;
  name: string;
  parameters: Json;
}

function toolsOf(raw: unknown): PlanTool[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((entry: unknown) => {
    const fn =
      isRecord(entry) && isRecord(entry.function) ? entry.function : {};
    const name = stringOf(fn.name);
    if (name.length === 0) {
      return [];
    }
    return [
      {
        description: stringOf(fn.description),
        name,
        parameters: isRecord(fn.parameters)
          ? fn.parameters
          : { properties: {}, type: "object" },
      },
    ];
  });
}

/** How the model answers, and the tools it may call. */
function answerRules(tools: readonly PlanTool[]): string {
  const lines = [
    "# How to answer here",
    "",
    "The conversation so far is in the user message, as a transcript from oldest to newest. Write the assistant's next turn in it.",
    "",
    'Answer with JSON. Put your message to the user in "reply", as you would write it in the chat itself.',
  ];
  if (tools.length === 0) {
    return lines.join("\n");
  }
  // Claude Code refuses a direct call with "No such tool available". Without
  // these lines, Haiku 5.5 often made one, and told the user search was down.
  lines.push(
    "",
    'The chat runs the tools below for you, after you answer. You can\'t run them yourself while you write this answer: they are not functions you can call here, and trying gives a "No such tool available" error. That error doesn\'t mean the tool is missing or broken, so never tell the user it is. When you need a tool, answer with the call in "toolCalls".',
    "",
    'To call tools, list the calls in "toolCalls", each with the tool\'s "name" and its "arguments". You may leave "reply" empty, or give a short note before the calls. The results come back in the next transcript, each in a tool_result tag, and you then write the next turn.',
    "",
    "## Tools"
  );
  for (const tool of tools) {
    lines.push(
      "",
      `### ${tool.name}`,
      ...(tool.description.length > 0 ? [tool.description] : []),
      `Arguments, as a JSON schema: ${JSON.stringify(tool.parameters)}`
    );
  }
  return lines.join("\n");
}

/** The schema of the model's answer. */
function answerSchema(tools: readonly PlanTool[]): Json {
  const reply = {
    description: "Your message to the user.",
    type: "string",
  };
  if (tools.length === 0) {
    return {
      additionalProperties: false,
      properties: { reply },
      required: ["reply"],
      type: "object",
    };
  }
  return {
    additionalProperties: false,
    properties: {
      reply,
      toolCalls: {
        description: "The tools to call, in order.",
        items: {
          additionalProperties: false,
          properties: {
            arguments: {
              description: "The tool's arguments, as its schema gives them.",
              type: "object",
            },
            name: { enum: tools.map((tool) => tool.name), type: "string" },
          },
          required: ["name", "arguments"],
          type: "object",
        },
        type: "array",
      },
    },
    required: [],
    type: "object",
  };
}

/** A message's text, from a string or from its text parts. */
function textOf(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .flatMap((part: unknown) =>
      isRecord(part) && part.type === "text" ? [stringOf(part.text)] : []
    )
    .join("");
}

/** A tool result's text. Chat sends text, and anything else goes as JSON. */
function resultText(output: unknown): string {
  if (!isRecord(output)) {
    return "";
  }
  return typeof output.value === "string"
    ? output.value
    : JSON.stringify(output.value ?? "");
}

/** One message of the transcript, or nothing when it has no text. */
function transcriptPart(message: ModelMessage): string[] {
  if (message.role === "user") {
    const text = textOf(message.content);
    return text.length > 0 ? [`<user>\n${text}\n</user>`] : [];
  }
  if (message.role === "assistant") {
    const lines: string[] = [];
    const text = textOf(message.content);
    if (text.length > 0) {
      lines.push(text);
    }
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type === "tool-call") {
          lines.push(
            `<tool_call name="${part.toolName}">${JSON.stringify(part.input ?? {})}</tool_call>`
          );
        }
      }
    }
    return lines.length > 0
      ? [`<assistant>\n${lines.join("\n")}\n</assistant>`]
      : [];
  }
  if (message.role === "tool") {
    return message.content.flatMap((part) =>
      part.type === "tool-result"
        ? [
            `<tool_result name="${part.toolName}">\n${resultText(part.output)}\n</tool_result>`,
          ]
        : []
    );
  }
  return [];
}

export interface PlanChatPrompt {
  /** The answer's JSON schema, for `--json-schema`. */
  schema: Json;
  system: string;
  /** The names the model may call, as Chat sent them. */
  toolNames: string[];
  user: string;
}

/**
 * Chat's request as one system prompt and one user message. `messages` come
 * from `toModelMessages`, so each tool result already has its tool's name.
 */
export function planChatPrompt(
  messages: readonly ModelMessage[],
  rawTools: unknown
): PlanChatPrompt {
  const tools = toolsOf(rawTools);
  const system: string[] = [];
  const transcript: string[] = [];
  for (const message of messages) {
    if (message.role === "system") {
      if (message.content.length > 0) {
        system.push(message.content);
      }
    } else {
      transcript.push(...transcriptPart(message));
    }
  }
  system.push(answerRules(tools));
  return {
    schema: answerSchema(tools),
    system: system.join("\n\n"),
    toolNames: tools.map((tool) => tool.name),
    user: `<transcript>\n${transcript.join("\n\n")}\n</transcript>`,
  };
}

export interface PlanChatAnswer {
  content: string;
  toolCalls: { arguments: Json; name: string }[];
}

/**
 * The model's answer as a reply and tool calls. A call to a tool Chat did not
 * offer is dropped, and arguments that are not an object become `{}`, which
 * Chat's own check then refuses.
 */
export function planChatAnswer(
  answer: unknown,
  toolNames: readonly string[]
): PlanChatAnswer {
  const value = isRecord(answer) ? answer : {};
  const calls = Array.isArray(value.toolCalls) ? value.toolCalls : [];
  return {
    content: stringOf(value.reply),
    toolCalls: calls.flatMap((call: unknown) => {
      if (!isRecord(call)) {
        return [];
      }
      const name = stringOf(call.name);
      return toolNames.includes(name)
        ? [{ arguments: isRecord(call.arguments) ? call.arguments : {}, name }]
        : [];
    }),
  };
}
