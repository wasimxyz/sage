import assert from "node:assert/strict";
import test from "node:test";

import {
  chatDefaults,
  choiceMissing,
  fallbackChatModel,
  isEmbedEntryModel,
  joinUses,
  legacyChatDefaults,
  type ModelInfo,
  type ModelSettings,
  modelFamily,
  modelSettingsError,
  modelUses,
  pulledModelOf,
  summaryModelNames,
  tidyModelNames,
} from "./model-settings.ts";

function settings(parts: Partial<ModelSettings> = {}): ModelSettings {
  return {
    chat: { contextLength: null, model: null, thinking: null },
    defaults: {
      embedModel: "nomic-embed-text",
      summaryModel: "qwen3.5:9b",
      tidyModel: "qwen3.5:9b",
    },
    embedModel: { name: "nomic-embed-text", source: "default" },
    embedModels: [{ family: "nomic-embed-text", tag: "nomic-embed-text" }],
    summaryModel: { name: "qwen3.5:9b", source: "default" },
    tidyModel: { name: "qwen3.5:9b", source: "default" },
    ...parts,
  };
}

function info(name: string, parts: Partial<ModelInfo> = {}): ModelInfo {
  return {
    completion: true,
    embedding: false,
    name,
    skipsThinking: true,
    thinking: true,
    ...parts,
  };
}

test("a new chat takes the saved defaults, and Sage's pick for the rest", () => {
  assert.deepEqual(chatDefaults(null), {
    contextLength: 32_768,
    model: "",
    thinking: true,
  });
  assert.deepEqual(
    chatDefaults(
      settings({
        chat: { contextLength: 16_384, model: "gpt-oss:20b", thinking: false },
      })
    ),
    { contextLength: 16_384, model: "gpt-oss:20b", thinking: false }
  );
  assert.equal(fallbackChatModel(["lfm2.5:8b", "qwen3.5:9b"]), "qwen3.5:9b");
  assert.equal(fallbackChatModel(["lfm2.5:8b"]), "lfm2.5:8b");
  assert.equal(fallbackChatModel([]), "");
});

test("Chat's last pick moves into the defaults once, and only when none is saved", () => {
  const legacy = {
    contextLength: 65_536,
    model: "gpt-oss:20b",
    thinking: false,
  };
  assert.deepEqual(legacyChatDefaults(settings(), legacy), {
    chatContextLength: 65_536,
    chatModel: "gpt-oss:20b",
    chatThinking: false,
  });
  assert.equal(legacyChatDefaults(settings(), null), null);
  const saved = settings({
    chat: { contextLength: null, model: "qwen3.5:9b", thinking: null },
  });
  assert.equal(legacyChatDefaults(saved, legacy), null);
  // A pick made before any model was listed saves no model.
  assert.equal(
    legacyChatDefaults(settings(), { ...legacy, model: "" })?.chatModel,
    null
  );
});

test("Dream lists writing models, and Tidy only those that can skip thinking", () => {
  const models = [
    info("qwen3.5:9b"),
    info("gpt-oss:20b", { skipsThinking: false }),
    info("nomic-embed-text:latest", { completion: false, embedding: true }),
  ];
  assert.deepEqual(summaryModelNames(models), ["qwen3.5:9b", "gpt-oss:20b"]);
  assert.deepEqual(tidyModelNames(models), ["qwen3.5:9b"]);
});

test("a choice is missing when no pulled model matches it as the core would", () => {
  const names = ["qwen3.5:9b-mlx", "gpt-oss:20b"];
  assert.equal(
    choiceMissing({ name: "qwen3.5:9b", source: "default" }, names),
    false
  );
  assert.equal(
    choiceMissing({ name: "qwen3.5:9b", source: "saved" }, names),
    true
  );
  assert.equal(
    choiceMissing({ name: "gpt-oss:20b", source: "saved" }, names),
    false
  );
});

test("an embedding model matches by family, past a host and a tag", () => {
  assert.equal(modelFamily("nomic-embed-text:latest"), "nomic-embed-text");
  assert.equal(
    modelFamily("registry.example:5000/library/nomic-embed-text:v1.5"),
    "nomic-embed-text"
  );
  const nomic = { family: "nomic-embed-text", tag: "nomic-embed-text" };
  assert.equal(
    pulledModelOf(nomic, ["qwen3.5:9b", "nomic-embed-text:latest"]),
    "nomic-embed-text:latest"
  );
  assert.equal(
    pulledModelOf({ family: "embeddinggemma", tag: "embeddinggemma" }, [
      "qwen3.5:9b",
    ]),
    null
  );
});

test("an embedding model whose tag names a size takes only that size", () => {
  const qwen = { family: "qwen3-embedding", tag: "qwen3-embedding:0.6b" };
  assert.equal(isEmbedEntryModel(qwen, "qwen3-embedding:0.6b"), true);
  assert.equal(isEmbedEntryModel(qwen, "qwen3-embedding:8b"), false);
  assert.equal(isEmbedEntryModel(qwen, "qwen3-embedding:latest"), false);
  assert.equal(
    pulledModelOf(qwen, ["qwen3-embedding:latest", "qwen3-embedding:0.6b"]),
    "qwen3-embedding:0.6b"
  );
  assert.equal(pulledModelOf(qwen, ["qwen3-embedding:8b"]), null);

  const chosen = settings({
    embedModel: { name: "qwen3-embedding", source: "saved" },
    embedModels: [
      { family: "nomic-embed-text", tag: "nomic-embed-text" },
      qwen,
    ],
  });
  assert.deepEqual(modelUses("qwen3-embedding:0.6b", chosen), ["search"]);
  assert.deepEqual(modelUses("qwen3-embedding:8b", chosen), []);
});

test("deleting a model names what Sage uses it for", () => {
  const chosen = settings({
    chat: { contextLength: null, model: "gpt-oss:20b", thinking: null },
    summaryModel: { name: "gpt-oss:20b", source: "saved" },
  });
  assert.deepEqual(modelUses("gpt-oss:20b", chosen), ["Dream", "new chats"]);
  assert.deepEqual(modelUses("qwen3.5:9b-mlx", chosen), ["Tidy"]);
  assert.deepEqual(modelUses("nomic-embed-text:latest", chosen), ["search"]);
  assert.deepEqual(modelUses("lfm2.5:8b", chosen), []);
  assert.equal(joinUses(["Dream"]), "Dream");
  assert.equal(joinUses(["Dream", "Tidy"]), "Dream and Tidy");
  assert.equal(
    joinUses(["Dream", "search", "Tidy"]),
    "Dream, search, and Tidy"
  );
});

test("a refused save says why, and anything else gets the fallback", () => {
  assert.equal(
    modelSettingsError(new Error("handler_failed: Locked"), "x"),
    "Unlock the app first."
  );
  assert.equal(
    modelSettingsError(new Error("EmbedModelFromEnv"), "x"),
    "SAGE_EMBED_MODEL sets this model."
  );
  assert.equal(modelSettingsError(new Error("InvalidRequest"), "x"), "x");
});
