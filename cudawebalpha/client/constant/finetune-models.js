/**
 * Curated fine-tuning catalog for the Projects tab.
 *
 * The Hugging Face browser (app/huggingface) searches the whole Hub live; this
 * file is the shortlist we have actually validated a LoRA run against, so the
 * Projects tab can show sane defaults instead of 2M repos.
 *
 * Every `id` below was verified to exist on the Hub on 2026-08-18.
 *
 * Fields
 *   id            Hub repo id, passed straight to from_pretrained
 *   label         what the user sees
 *   family        key into python/services/model_template_util.py
 *   params        parameter count in billions (for sorting / VRAM math)
 *   modality      'text' | 'vision'  (vision = accepts images)
 *   gated         true when the repo needs an accepted licence + HF token
 *   minVramGb     rough floor for QLoRA (4-bit, rank 16, seq 1024, bs 1)
 *   targetModules LoRA injection points; null = let peft infer
 *   notes         anything the operator needs to know before pressing train
 *
 * minVramGb is deliberately conservative. It is measured against the trainer's
 * defaults (4-bit NF4 + gradient checkpointing). Raising sequence length or
 * rank moves it up fast; VLMs move it up faster because image tokens dominate.
 */

/** LoRA targets for the standard llama-style attention+MLP stack. */
const ATTN_MLP = ['q_proj', 'k_proj', 'v_proj', 'o_proj', 'gate_proj', 'up_proj', 'down_proj'];

/** Attention only - cheaper, lower quality; used for the tightest cards. */
const ATTN_ONLY = ['q_proj', 'k_proj', 'v_proj', 'o_proj'];

export const LANGUAGE_MODELS = [
  // --- Qwen3 -------------------------------------------------------------
  {
    id: 'Qwen/Qwen3-0.6B',
    label: 'Qwen3 0.6B',
    family: 'qwen3',
    params: 0.6,
    modality: 'text',
    gated: false,
    minVramGb: 4,
    targetModules: ATTN_MLP,
    notes: 'Smallest useful model. Good for smoke-testing a pipeline end to end.'
  },
  {
    id: 'Qwen/Qwen3-1.7B',
    label: 'Qwen3 1.7B',
    family: 'qwen3',
    params: 1.7,
    modality: 'text',
    gated: false,
    minVramGb: 5,
    targetModules: ATTN_MLP
  },
  {
    id: 'Qwen/Qwen3-4B-Instruct-2507',
    label: 'Qwen3 4B Instruct (2507)',
    family: 'qwen3',
    params: 4,
    modality: 'text',
    gated: false,
    minVramGb: 6,
    targetModules: ATTN_MLP,
    notes: 'Best quality-per-GB on a 6-8 GB laptop GPU. Default recommendation.',
    recommended: true
  },
  {
    id: 'Qwen/Qwen3-8B',
    label: 'Qwen3 8B',
    family: 'qwen3',
    params: 8,
    modality: 'text',
    gated: false,
    minVramGb: 9,
    targetModules: ATTN_MLP,
    recommended: true
  },
  {
    id: 'Qwen/Qwen3-14B',
    label: 'Qwen3 14B',
    family: 'qwen3',
    params: 14,
    modality: 'text',
    gated: false,
    minVramGb: 14,
    targetModules: ATTN_MLP
  },
  {
    id: 'Qwen/Qwen3-32B',
    label: 'Qwen3 32B',
    family: 'qwen3',
    params: 32,
    modality: 'text',
    gated: false,
    minVramGb: 26,
    targetModules: ATTN_MLP,
    notes: 'Single-node only above ~24 GB; otherwise route through cudawebDC.'
  },

  // --- Llama -------------------------------------------------------------
  {
    id: 'meta-llama/Llama-3.2-1B-Instruct',
    label: 'Llama 3.2 1B Instruct',
    family: 'llama3',
    params: 1,
    modality: 'text',
    gated: true,
    minVramGb: 4,
    targetModules: ATTN_MLP,
    notes: 'Gated: accept the Llama licence on the Hub and set an HF token first.'
  },
  {
    id: 'meta-llama/Llama-3.2-3B-Instruct',
    label: 'Llama 3.2 3B Instruct',
    family: 'llama3',
    params: 3,
    modality: 'text',
    gated: true,
    minVramGb: 6,
    targetModules: ATTN_MLP
  },
  {
    id: 'meta-llama/Llama-3.1-8B-Instruct',
    label: 'Llama 3.1 8B Instruct',
    family: 'llama3',
    params: 8,
    modality: 'text',
    gated: true,
    minVramGb: 9,
    targetModules: ATTN_MLP
  },
  {
    id: 'meta-llama/Llama-3.3-70B-Instruct',
    label: 'Llama 3.3 70B Instruct',
    family: 'llama3',
    params: 70,
    modality: 'text',
    gated: true,
    minVramGb: 48,
    targetModules: ATTN_MLP,
    notes: 'Does not fit any single consumer card. cudawebDC cluster only.'
  },

  // --- Gemma -------------------------------------------------------------
  {
    id: 'google/gemma-3-1b-it',
    label: 'Gemma 3 1B IT',
    family: 'gemma',
    params: 1,
    modality: 'text',
    gated: true,
    minVramGb: 4,
    targetModules: ATTN_MLP
  },
  {
    id: 'google/gemma-4-31B-it',
    label: 'Gemma 4 31B IT',
    family: 'gemma',
    params: 31,
    modality: 'vision',
    gated: false,
    minVramGb: 26,
    targetModules: ATTN_MLP,
    notes: 'Natively multimodal. Unlike Gemma 3, this one is not gated.'
  },
  {
    id: 'google/gemma-4-26B-A4B-it',
    label: 'Gemma 4 26B-A4B IT (MoE)',
    family: 'gemma',
    params: 26,
    modality: 'vision',
    gated: false,
    minVramGb: 22,
    targetModules: ATTN_MLP,
    notes: 'Mixture of experts: 26B total, ~4B active. Do not target expert routers with LoRA.'
  },

  // --- Mistral -----------------------------------------------------------
  {
    id: 'mistralai/Mistral-7B-Instruct-v0.3',
    label: 'Mistral 7B Instruct v0.3',
    family: 'mistral',
    params: 7,
    modality: 'text',
    gated: false,
    minVramGb: 8,
    targetModules: ATTN_MLP
  },
  {
    id: 'mistralai/Ministral-8B-Instruct-2410',
    label: 'Ministral 8B Instruct',
    family: 'mistral',
    params: 8,
    modality: 'text',
    gated: false,
    minVramGb: 9,
    targetModules: ATTN_MLP
  },

  // --- Phi ---------------------------------------------------------------
  {
    id: 'microsoft/Phi-4-mini-instruct',
    label: 'Phi-4 Mini Instruct',
    family: 'phi4',
    params: 3.8,
    modality: 'text',
    gated: false,
    minVramGb: 6,
    targetModules: ['qkv_proj', 'o_proj', 'gate_up_proj', 'down_proj'],
    notes: 'Phi packs QKV and gate/up into fused projections - target names differ from llama.'
  },
  {
    id: 'microsoft/phi-4',
    label: 'Phi-4 14B',
    family: 'phi4',
    params: 14,
    modality: 'text',
    gated: false,
    minVramGb: 14,
    targetModules: ATTN_MLP
  },

  // --- Others ------------------------------------------------------------
  {
    id: 'deepseek-ai/DeepSeek-R1-Distill-Qwen-7B',
    label: 'DeepSeek-R1 Distill Qwen 7B',
    family: 'deepseek_r1',
    params: 7,
    modality: 'text',
    gated: false,
    minVramGb: 9,
    targetModules: ATTN_MLP,
    notes: 'Reasoning model: training targets should include the <think> block or it will be unlearned.'
  },
  {
    id: 'openai/gpt-oss-20b',
    label: 'gpt-oss 20B',
    family: 'gpt_oss',
    params: 20,
    modality: 'text',
    gated: false,
    minVramGb: 16,
    targetModules: ATTN_MLP
  },
  {
    id: 'ibm-granite/granite-4.1-8b',
    label: 'Granite 4.1 8B',
    family: 'granite',
    params: 8,
    modality: 'text',
    gated: false,
    minVramGb: 9,
    targetModules: ATTN_MLP
  },
  {
    id: 'HuggingFaceTB/SmolLM3-3B',
    label: 'SmolLM3 3B',
    family: 'smollm',
    params: 3,
    modality: 'text',
    gated: false,
    minVramGb: 5,
    targetModules: ATTN_MLP
  }
];

export const VISION_LANGUAGE_MODELS = [
  // --- Qwen3-VL ----------------------------------------------------------
  {
    id: 'Qwen/Qwen3-VL-2B-Instruct',
    label: 'Qwen3-VL 2B Instruct',
    family: 'qwen_vl',
    params: 2,
    modality: 'vision',
    gated: false,
    minVramGb: 6,
    targetModules: ATTN_MLP,
    freezeVisionTower: true,
    notes: 'Smallest VLM that trains on a 6 GB card. Vision tower frozen by default.',
    recommended: true
  },
  {
    id: 'Qwen/Qwen3-VL-4B-Instruct',
    label: 'Qwen3-VL 4B Instruct',
    family: 'qwen_vl',
    params: 4,
    modality: 'vision',
    gated: false,
    minVramGb: 8,
    targetModules: ATTN_MLP,
    freezeVisionTower: true,
    recommended: true
  },
  {
    id: 'Qwen/Qwen3-VL-8B-Instruct',
    label: 'Qwen3-VL 8B Instruct',
    family: 'qwen_vl',
    params: 8,
    modality: 'vision',
    gated: false,
    minVramGb: 12,
    targetModules: ATTN_MLP,
    freezeVisionTower: true
  },
  {
    id: 'Qwen/Qwen3-VL-32B-Instruct',
    label: 'Qwen3-VL 32B Instruct',
    family: 'qwen_vl',
    params: 32,
    modality: 'vision',
    gated: false,
    minVramGb: 28,
    targetModules: ATTN_MLP,
    freezeVisionTower: true
  },

  // --- Qwen3.5 / 3.6 (natively multimodal, no separate -VL line) ---------
  {
    id: 'Qwen/Qwen3.5-2B',
    label: 'Qwen3.5 2B',
    family: 'qwen_vl',
    params: 2,
    modality: 'vision',
    gated: false,
    minVramGb: 6,
    targetModules: ATTN_MLP,
    freezeVisionTower: true,
    notes: 'Qwen3.5 is multimodal in the base line - there is no separate -VL variant.'
  },
  {
    id: 'Qwen/Qwen3.5-4B',
    label: 'Qwen3.5 4B',
    family: 'qwen_vl',
    params: 4,
    modality: 'vision',
    gated: false,
    minVramGb: 8,
    targetModules: ATTN_MLP,
    freezeVisionTower: true
  },
  {
    id: 'Qwen/Qwen3.5-9B',
    label: 'Qwen3.5 9B',
    family: 'qwen_vl',
    params: 9,
    modality: 'vision',
    gated: false,
    minVramGb: 12,
    targetModules: ATTN_MLP,
    freezeVisionTower: true
  },
  {
    id: 'Qwen/Qwen3.6-27B',
    label: 'Qwen3.6 27B',
    family: 'qwen_vl',
    params: 27,
    modality: 'vision',
    gated: false,
    minVramGb: 24,
    targetModules: ATTN_MLP,
    freezeVisionTower: true
  },
  {
    id: 'Qwen/Qwen3.6-35B-A3B',
    label: 'Qwen3.6 35B-A3B (MoE)',
    family: 'qwen_vl',
    params: 35,
    modality: 'vision',
    gated: false,
    minVramGb: 28,
    targetModules: ATTN_MLP,
    freezeVisionTower: true,
    notes: '35B total / ~3B active. Cheap to run, still needs the full weights resident.'
  },

  // --- Qwen2.5-VL (still the most-downloaded VLM; keep for continuity) ----
  {
    id: 'Qwen/Qwen2.5-VL-3B-Instruct',
    label: 'Qwen2.5-VL 3B Instruct',
    family: 'qwen_vl',
    params: 3,
    modality: 'vision',
    gated: false,
    minVramGb: 7,
    targetModules: ATTN_MLP,
    freezeVisionTower: true
  },
  {
    id: 'Qwen/Qwen2.5-VL-7B-Instruct',
    label: 'Qwen2.5-VL 7B Instruct',
    family: 'qwen_vl',
    params: 7,
    modality: 'vision',
    gated: false,
    minVramGb: 11,
    targetModules: ATTN_MLP,
    freezeVisionTower: true
  },

  // --- Gemma multimodal --------------------------------------------------
  {
    id: 'google/gemma-3-4b-it',
    label: 'Gemma 3 4B IT',
    family: 'gemma_vl',
    params: 4,
    modality: 'vision',
    gated: true,
    minVramGb: 8,
    targetModules: ATTN_MLP,
    freezeVisionTower: true,
    notes: 'Gated: accept the Gemma licence on the Hub first.'
  },
  {
    id: 'google/gemma-3-12b-it',
    label: 'Gemma 3 12B IT',
    family: 'gemma_vl',
    params: 12,
    modality: 'vision',
    gated: true,
    minVramGb: 14,
    targetModules: ATTN_MLP,
    freezeVisionTower: true
  },
  {
    id: 'google/gemma-3-27b-it',
    label: 'Gemma 3 27B IT',
    family: 'gemma_vl',
    params: 27,
    modality: 'vision',
    gated: true,
    minVramGb: 24,
    targetModules: ATTN_MLP,
    freezeVisionTower: true
  },

  // --- Llama vision ------------------------------------------------------
  {
    id: 'meta-llama/Llama-3.2-11B-Vision-Instruct',
    label: 'Llama 3.2 11B Vision Instruct',
    family: 'mllama',
    params: 11,
    modality: 'vision',
    gated: true,
    minVramGb: 14,
    targetModules: ATTN_ONLY,
    freezeVisionTower: true,
    notes: 'Cross-attention architecture - LoRA on the MLP stack destabilises it; attention only.'
  },

  // --- Others ------------------------------------------------------------
  {
    id: 'mistralai/Pixtral-12B-2409',
    label: 'Pixtral 12B',
    family: 'pixtral',
    params: 12,
    modality: 'vision',
    gated: false,
    minVramGb: 14,
    targetModules: ATTN_MLP,
    freezeVisionTower: true
  },
  {
    id: 'OpenGVLab/InternVL3-8B',
    label: 'InternVL3 8B',
    family: 'internvl',
    params: 8,
    modality: 'vision',
    gated: false,
    minVramGb: 12,
    targetModules: ATTN_MLP,
    freezeVisionTower: true,
    notes: 'Needs trust_remote_code; the repo ships its own modelling code.'
  }
];

/** Everything, for a single flat picker. */
export const FINETUNE_MODELS = [...LANGUAGE_MODELS, ...VISION_LANGUAGE_MODELS];

export const MODEL_BY_ID = Object.fromEntries(FINETUNE_MODELS.map(m => [m.id, m]));

/**
 * Models this node can actually train, given its VRAM.
 * @param {number} vramBytes total VRAM across all local CUDA devices
 * @param {'text'|'vision'|'all'} modality
 */
export function modelsThatFit(vramBytes, modality = 'all') {
  const gb = vramBytes / 1024 ** 3;
  const pool =
    modality === 'text'
      ? LANGUAGE_MODELS
      : modality === 'vision'
        ? VISION_LANGUAGE_MODELS
        : FINETUNE_MODELS;
  return pool.filter(m => m.minVramGb <= gb);
}

/**
 * Split the catalog into what fits locally and what needs the cluster, so the
 * Projects tab can offer a cudawebDC run instead of just greying the row out.
 */
export function partitionByVram(vramBytes, modality = 'all') {
  const gb = vramBytes / 1024 ** 3;
  const pool =
    modality === 'text'
      ? LANGUAGE_MODELS
      : modality === 'vision'
        ? VISION_LANGUAGE_MODELS
        : FINETUNE_MODELS;
  return {
    local: pool.filter(m => m.minVramGb <= gb),
    needsCluster: pool.filter(m => m.minVramGb > gb)
  };
}
