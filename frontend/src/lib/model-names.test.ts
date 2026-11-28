import assert from "node:assert/strict";
import test from "node:test";

import { modelDisplayName } from "./model-names.ts";

test("modelDisplayName reads a tag as its family, size, and variant", () => {
  assert.equal(modelDisplayName("qwen3.5:9b"), "Qwen 3.5 9B");
  assert.equal(modelDisplayName("qwen3.5:9b-mlx"), "Qwen 3.5 9B MLX");
  assert.equal(modelDisplayName("qwen3.5:9b-mlx-bf16"), "Qwen 3.5 9B MLX BF16");
  assert.equal(
    modelDisplayName("qwen3.5:27b-coding-nvfp4"),
    "Qwen 3.5 27B Coding NVFP4"
  );
  assert.equal(modelDisplayName("lfm2.5:8b"), "LFM2.5 8B");
});

test("modelDisplayName writes sizes the way model makers do", () => {
  assert.equal(
    modelDisplayName("qwen3.5:35b-a3b-q4_K_M"),
    "Qwen 3.5 35B-A3B Q4_K_M"
  );
  assert.equal(modelDisplayName("gemma3n:e2b"), "Gemma 3n E2B");
  assert.equal(modelDisplayName("mixtral:8x7b"), "Mixtral 8x7B");
  assert.equal(modelDisplayName("smollm2:135m"), "SmolLM2 135M");
  assert.equal(modelDisplayName("gemma3:4b-it-qat"), "Gemma 3 4B IT QAT");
});

test("modelDisplayName drops latest and names a family's default download", () => {
  assert.equal(modelDisplayName("nomic-embed-text:latest"), "Nomic Embed Text");
  assert.equal(modelDisplayName("phi4:latest"), "Phi-4 14B");
  assert.equal(modelDisplayName("phi4:14b"), "Phi-4 14B");
  assert.equal(
    modelDisplayName("qwen3-coder-next:q8_0"),
    "Qwen 3 Coder Next 80B-A3B Q8_0"
  );
});

test("modelDisplayName keeps a whole tag's name and adds its variant", () => {
  assert.equal(modelDisplayName("deepseek-r1:14b"), "DeepSeek R1 Distill 14B");
  assert.equal(
    modelDisplayName("qwen3-coder:30b-a3b-q8_0"),
    "Qwen 3 Coder 30B-A3B Q8_0"
  );
  assert.equal(modelDisplayName("llama4:16x17b"), "Llama 4 Scout 17B-16E");
});

test("modelDisplayName shows a tag it doesn't know as it is", () => {
  assert.equal(modelDisplayName("unknown:8b"), "unknown:8b");
  assert.equal(
    modelDisplayName("hf.co/someone/model:Q4_K_M"),
    "hf.co/someone/model:Q4_K_M"
  );
});
