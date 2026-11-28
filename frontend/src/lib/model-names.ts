/**
 * Sage's own names for Ollama models, kept by hand. It started from the
 * names in the canirun.ai catalog and the model list on ollama.com, and
 * leaves out models that Ollama runs only in its cloud.
 *
 * A tag such as `qwen3.5:9b-mlx` reads as its family's name, then each part
 * after the colon: "Qwen 3.5 9B MLX". `tagNames` names a tag whose parts
 * don't say enough, and a variant of it adds its own parts after that name.
 * A tag whose family isn't listed shows as it is.
 */

/** Names for the part of a tag before the colon. */
const familyNames: Readonly<Record<string, string>> = {
  alfred: "Alfred",
  "all-minilm": "all-MiniLM",
  "athene-v2": "Athene V2",
  "autotrust-jev": "AutoTrust Jev",
  aya: "Aya 23",
  "aya-expanse": "Aya Expanse",
  bakllava: "BakLLaVA",
  "bespoke-minicheck": "Bespoke MiniCheck",
  "bge-large": "BGE Large",
  "bge-m3": "BGE-M3",
  "bonsai-2": "Bonsai 2",
  clef: "Clef",
  "clef-flash": "Clef Flash",
  codebooga: "CodeBooga",
  codegeex4: "CodeGeeX4",
  codegemma: "CodeGemma",
  codellama: "Code Llama",
  codeqwen: "CodeQwen 1.5",
  codestral: "Codestral",
  codeup: "CodeUp",
  cogito: "Cogito",
  "cogito-2.1": "Cogito 2.1",
  "command-a": "Command A",
  "command-r": "Command R",
  "command-r-plus": "Command R+",
  "command-r7b": "Command R7B",
  "command-r7b-arabic": "Command R7B Arabic",
  d1: "d1",
  "d1-omni": "d1 Omni",
  d3: "d3",
  dbrx: "DBRX",
  deepcoder: "DeepCoder",
  deepscaler: "DeepScaleR",
  "deepseek-coder": "DeepSeek Coder",
  "deepseek-coder-v2": "DeepSeek Coder V2",
  "deepseek-llm": "DeepSeek LLM",
  "deepseek-ocr": "DeepSeek OCR",
  "deepseek-r1": "DeepSeek R1",
  "deepseek-v2": "DeepSeek V2",
  "deepseek-v2.5": "DeepSeek V2.5",
  "deepseek-v3": "DeepSeek V3",
  "deepseek-v3.1": "DeepSeek V3.1",
  "deepseek-v3.2": "DeepSeek V3.2",
  devstral: "Devstral",
  "devstral-2": "Devstral 2",
  "devstral-small-2": "Devstral Small 2",
  "dolphin-llama3": "Dolphin Llama 3",
  "dolphin-mistral": "Dolphin Mistral",
  "dolphin-mixtral": "Dolphin Mixtral",
  "dolphin-phi": "Dolphin Phi",
  dolphin3: "Dolphin 3",
  dolphincoder: "DolphinCoder",
  "duckdb-nsql": "DuckDB-NSQL",
  embeddinggemma: "EmbeddingGemma",
  "embeddinggemma-2": "EmbeddingGemma 2",
  everythinglm: "EverythingLM",
  "exaone-deep": "EXAONE Deep",
  "exaone3.5": "EXAONE 3.5",
  falcon: "Falcon",
  falcon2: "Falcon 2",
  falcon3: "Falcon 3",
  "firefunction-v2": "FireFunction V2",
  flint: "Flint",
  functiongemma: "FunctionGemma",
  gemma: "Gemma",
  gemma2: "Gemma 2",
  gemma3: "Gemma 3",
  gemma3n: "Gemma 3n",
  gemma4: "Gemma 4",
  "glm-4.6": "GLM-4.6",
  "glm-4.7-flash": "GLM-4.7 Flash",
  "glm-ocr": "GLM-OCR",
  glm4: "GLM-4",
  goliath: "Goliath",
  "gpt-oss": "GPT-OSS",
  "gpt-oss-safeguard": "GPT-OSS Safeguard",
  "granite-code": "Granite Code",
  "granite-embedding": "Granite Embedding",
  "granite3-dense": "Granite 3 Dense",
  "granite3-guardian": "Granite 3 Guardian",
  "granite3-moe": "Granite 3 MoE",
  "granite3.1-dense": "Granite 3.1 Dense",
  "granite3.1-moe": "Granite 3.1 MoE",
  "granite3.2": "Granite 3.2",
  "granite3.2-vision": "Granite 3.2 Vision",
  "granite3.3": "Granite 3.3",
  granite4: "Granite 4",
  "granite4.1": "Granite 4.1",
  "granite4.1-guardian": "Granite 4.1 Guardian",
  "granite4.2": "Granite 4.2",
  hermes3: "Hermes 3",
  "ibm/granite4.1": "Granite 4.1",
  "inkling-2-mini": "Inkling 2 Mini",
  internlm2: "InternLM2",
  kev: "Kev",
  "laguna-s-2.1": "Laguna S 2.1",
  "laguna-xs-2.1": "Laguna XS 2.1",
  "laguna-xs.2": "Laguna XS.2",
  laya: "Laya",
  lfm2: "LFM2",
  "lfm2.5": "LFM2.5",
  "lfm2.5-thinking": "LFM2.5 Thinking",
  lfm3: "LFM3",
  "lfm3-audio": "LFM3 Audio",
  "lfm3-omni": "LFM3 Omni",
  "lfm3-vl": "LFM3 VL",
  "llama-guard3": "Llama Guard 3",
  "llama-pro": "LLaMA Pro",
  llama2: "Llama 2",
  "llama2-chinese": "Llama 2 Chinese",
  "llama2-uncensored": "Llama 2 Uncensored",
  llama3: "Llama 3",
  "llama3-chatqa": "Llama 3 ChatQA",
  "llama3-gradient": "Llama 3 Gradient",
  "llama3-groq-tool-use": "Llama 3 Groq Tool Use",
  "llama3.1": "Llama 3.1",
  "llama3.2": "Llama 3.2",
  "llama3.2-vision": "Llama 3.2 Vision",
  "llama3.3": "Llama 3.3",
  llama4: "Llama 4",
  llava: "LLaVA",
  "llava-llama3": "LLaVA Llama 3",
  "llava-phi3": "LLaVA Phi-3",
  magicoder: "Magicoder",
  magistral: "Magistral",
  "marco-o1": "Marco-o1",
  mathstral: "Mathstral",
  medgemma: "MedGemma",
  "medgemma1.5": "MedGemma 1.5",
  meditron: "Meditron",
  medllama2: "MedLlama 2",
  megadolphin: "MegaDolphin",
  "mimo-v2.6": "MiMo V2.6",
  "minicpm-v": "MiniCPM-V",
  "minicpm-v4.5": "MiniCPM-V 4.5",
  "minicpm-v4.6": "MiniCPM-V 4.6",
  "ministral-3": "Ministral 3",
  mistral: "Mistral",
  "mistral-large": "Mistral Large",
  "mistral-medium-3.5": "Mistral Medium 3.5",
  "mistral-nemo": "Mistral Nemo",
  "mistral-openorca": "Mistral OpenOrca",
  "mistral-small": "Mistral Small",
  "mistral-small3.1": "Mistral Small 3.1",
  "mistral-small3.2": "Mistral Small 3.2",
  mistrallite: "MistralLite",
  mixtral: "Mixtral",
  moondream: "Moondream 2",
  "muse-glimmer": "Muse Glimmer",
  "mxbai-embed-large": "mxbai Embed Large",
  nemotron: "Nemotron",
  "nemotron-3-nano": "Nemotron 3 Nano",
  "nemotron-3-super": "Nemotron 3 Super",
  "nemotron-3.5-bolt": "Nemotron 3.5 Bolt",
  "nemotron-3.5-lightning": "Nemotron 3.5 Lightning",
  "nemotron-3.5-super": "Nemotron 3.5 Super",
  "nemotron-cascade-2": "Nemotron Cascade 2",
  "nemotron-mini": "Nemotron Mini",
  nemotron3: "Nemotron 3 Nano Omni",
  "neural-chat": "Neural Chat",
  nexusraven: "NexusRaven",
  nimble: "Nimble",
  "nimble-v3": "Nimble V3",
  "nomic-embed-text": "Nomic Embed Text",
  "nomic-embed-text-v2-moe": "Nomic Embed Text V2 MoE",
  "north-mini-code-1.0": "North Mini Code",
  notus: "Notus",
  notux: "Notux",
  "nous-hermes": "Nous Hermes",
  "nous-hermes2": "Nous Hermes 2",
  "nous-hermes2-mixtral": "Nous Hermes 2 Mixtral",
  nuextract: "NuExtract",
  "olmo-3": "Olmo 3",
  "olmo-3.1": "Olmo 3.1",
  olmo2: "OLMo 2",
  "open-orca-platypus2": "OpenOrca Platypus 2",
  openchat: "OpenChat",
  opencoder: "OpenCoder",
  openhermes: "OpenHermes 2.5",
  openthinker: "OpenThinker",
  "orca-mini": "Orca Mini",
  orca2: "Orca 2",
  ornith: "Ornith 1.0",
  "ornith-1.5": "Ornith 1.5",
  "paraphrase-multilingual": "Paraphrase Multilingual",
  phi: "Phi-2",
  phi3: "Phi-3",
  "phi3.5": "Phi-3.5",
  phi4: "Phi-4",
  "phi4-mini": "Phi-4 Mini",
  "phi4-mini-reasoning": "Phi-4 Mini Reasoning",
  "phi4-reasoning": "Phi-4 Reasoning",
  "phind-codellama": "Phind Code Llama",
  phonon: "Phonon",
  "pplx-decider": "PPLX Decider",
  "pplx-decider-flash": "PPLX Decider Flash",
  qwen: "Qwen 1.5",
  qwen2: "Qwen 2",
  "qwen2-math": "Qwen 2 Math",
  "qwen2.5": "Qwen 2.5",
  "qwen2.5-coder": "Qwen 2.5 Coder",
  "qwen2.5vl": "Qwen 2.5 VL",
  qwen3: "Qwen 3",
  "qwen3-coder": "Qwen 3 Coder",
  "qwen3-coder-next": "Qwen 3 Coder Next",
  "qwen3-embedding": "Qwen 3 Embedding",
  "qwen3-next": "Qwen 3 Next",
  "qwen3-vl": "Qwen 3 VL",
  "qwen3.5": "Qwen 3.5",
  "qwen3.6": "Qwen 3.6",
  "qwen3.8": "Qwen 3.8",
  "qwen3.8-flash-next": "Qwen 3.8 Flash Next",
  qwq: "QwQ",
  "r1-1776": "R1 1776",
  "reader-lm": "Reader LM",
  reflection: "Reflection",
  "ripple-preview": "Ripple Preview",
  "rnj-1": "Rnj-1",
  sailor2: "Sailor 2",
  "samantha-mistral": "Samantha Mistral",
  shieldgemma: "ShieldGemma",
  smallthinker: "SmallThinker",
  smollm: "SmolLM",
  smollm2: "SmolLM2",
  "snowflake-arctic-embed": "Snowflake Arctic Embed",
  "snowflake-arctic-embed2": "Snowflake Arctic Embed 2",
  solar: "Solar",
  "solar-pro": "Solar Pro",
  sqlcoder: "SQLCoder",
  "stable-beluga": "Stable Beluga",
  "stable-code": "Stable Code",
  "stablelm-zephyr": "StableLM Zephyr",
  stablelm2: "StableLM 2",
  starcoder: "StarCoder",
  starcoder2: "StarCoder2",
  "starling-lm": "Starling LM",
  "strands-decider": "Strands Decider",
  tev1: "Tev1",
  tinydolphin: "TinyDolphin",
  tinyllama: "TinyLlama",
  translategemma: "TranslateGemma",
  tulu3: "Tülu 3",
  vicuna: "Vicuna",
  "wizard-math": "WizardMath",
  "wizard-vicuna": "Wizard Vicuna",
  "wizard-vicuna-uncensored": "Wizard Vicuna Uncensored",
  wizardcoder: "WizardCoder",
  wizardlm: "WizardLM",
  "wizardlm-uncensored": "WizardLM Uncensored",
  wizardlm2: "WizardLM 2",
  xwinlm: "Xwin-LM",
  "yarn-llama2": "Yarn Llama 2",
  "yarn-mistral": "Yarn Mistral",
  yi: "Yi 1.5",
  "yi-coder": "Yi-Coder",
  zephyr: "Zephyr",
};

/**
 * Names for whole tags, for a model whose tag leaves out its name, its size,
 * its active parameters, or that it is a distill. Most come from the
 * canirun.ai catalog. A tag without a colon is the family's default
 * download.
 */
const tagNames: Readonly<Record<string, string>> = {
  "deepseek-r1:1.5b": "DeepSeek R1 Distill 1.5B",
  "deepseek-r1:7b": "DeepSeek R1 Distill 7B",
  "deepseek-r1:8b": "DeepSeek R1 Distill 8B",
  "deepseek-r1:14b": "DeepSeek R1 Distill 14B",
  "deepseek-r1:32b": "DeepSeek R1 Distill 32B",
  "deepseek-r1:70b": "DeepSeek R1 Distill 70B",
  "devstral-small-2": "Devstral Small 2 24B",
  "llama4:16x17b": "Llama 4 Scout 17B-16E",
  "llama4:128x17b": "Llama 4 Maverick 17B-128E",
  "llama4:maverick": "Llama 4 Maverick 17B-128E",
  "llama4:scout": "Llama 4 Scout 17B-16E",
  "mistral-nemo": "Mistral Nemo 12B",
  "mistral-small": "Mistral Small 3.1 24B",
  "muse-glimmer": "Muse Glimmer 30B",
  "ornith:35b": "Ornith 1.0 35B-A3B",
  phi4: "Phi-4 14B",
  "qwen3-coder-next": "Qwen 3 Coder Next 80B-A3B",
  "qwen3-coder:30b": "Qwen 3 Coder 30B-A3B",
  "qwen3-next:80b": "Qwen 3 Next 80B-A3B",
};

/** Parts of a tag that read as a word in capitals, or in their own case. */
const partWords: Readonly<Record<string, string>> = {
  awq: "AWQ",
  gguf: "GGUF",
  it: "IT",
  mlx: "MLX",
  moe: "MoE",
  mtp: "MTP",
  ocr: "OCR",
  qat: "QAT",
  vl: "VL",
};

const sizePart = /^(?:e?\d+(?:\.\d+)?[bkm]|\d+x\d+b)$/iu;
const activePart = /^a\d+(?:\.\d+)?b$/iu;
const expertsPart = /^(\d+)x(\d+)b$/iu;
const hasDigit = /\d/u;
const wordBreak = /[\s-]/u;

/**
 * The name to show for a pulled model's Ollama tag, such as "Qwen 3.5 9B
 * MLX" for `qwen3.5:9b-mlx`. A tag Sage doesn't know shows as it is.
 */
export function modelDisplayName(tag: string): string {
  const pulled = tag.endsWith(":latest")
    ? tag.slice(0, -":latest".length)
    : tag;
  const colon = pulled.indexOf(":");
  const family = colon === -1 ? pulled : pulled.slice(0, colon);
  const parts = colon === -1 ? [] : pulled.slice(colon + 1).split("-");
  // The longest leading run of parts that has a name of its own.
  for (let count = parts.length; count > 0; count -= 1) {
    const named = tagNames[`${family}:${parts.slice(0, count).join("-")}`];
    if (named) {
      return joinName(named, parts.slice(count));
    }
  }
  // A tag with no size, such as `qwen3-coder-next:q8_0`, is a variant of
  // the family's default download.
  const defaultName = tagNames[family];
  if (defaultName && !(parts[0] && sizePart.test(parts[0]))) {
    return joinName(defaultName, parts);
  }
  const familyName = familyNames[family];
  return familyName ? joinName(familyName, parts) : tag;
}

function joinName(name: string, parts: readonly string[]): string {
  const words = [name];
  // A part the name already says, such as the A3B in "Qwen 3 Coder 30B-A3B"
  // for `qwen3-coder:30b-a3b-q8_0`, isn't said twice.
  const said = new Set(name.toLowerCase().split(wordBreak));
  let previous: string | null = null;
  for (const part of parts) {
    const word = partWord(part);
    if (said.has(word.toLowerCase())) {
      previous = part;
      continue;
    }
    // Active parameters join the size before them, as in 35B-A3B.
    if (previous !== null && activePart.test(part) && sizePart.test(previous)) {
      words[words.length - 1] = `${words.at(-1)}-${word}`;
    } else {
      words.push(word);
    }
    said.add(word.toLowerCase());
    previous = part;
  }
  return words.join(" ");
}

function partWord(part: string): string {
  const known = partWords[part.toLowerCase()];
  if (known) {
    return known;
  }
  // A mixture of experts, such as 8x7b, keeps its x.
  const experts = expertsPart.exec(part);
  if (experts) {
    return `${experts[1]}x${experts[2]}B`;
  }
  // Sizes and quantizations, such as 9b, e2b, q4_K_M, and bf16.
  if (hasDigit.test(part)) {
    return part.toUpperCase();
  }
  return part.charAt(0).toUpperCase() + part.slice(1);
}
