/**
 * How many layers a model has, and what one layer weighs.
 *
 * The coordinator refuses to place a model without these two numbers, and it
 * is right to: placement divides layers by the memory each machine has, so a
 * guessed layer size produces an assignment that looks fine and then does not
 * fit. The desktop app was not sending them at all, which is why every
 * distributed load came back with
 *
 *   "layers and bytesPerLayer are required to place a model. They come from
 *    the model's own config; guessing them would produce a placement that does
 *    not fit."
 *
 * Both numbers are read from the checkpoint on disk. In order of preference:
 *
 *   1. The safetensors headers. Every .safetensors file starts with an 8-byte
 *      little-endian header length followed by JSON giving each tensor's
 *      dtype, shape and byte range. Summing the ranges of the tensors that
 *      belong to one layer is not an estimate - it is the exact number of
 *      bytes that layer occupies, in whatever quantisation the checkpoint was
 *      saved in. Only the header is read, never the weights.
 *
 *   2. Arithmetic from config.json, for checkpoints saved as .bin/.pth, whose
 *      layout cannot be read without unpickling. Attention plus MLP from the
 *      declared widths, at the declared dtype.
 *
 *   3. Total weight bytes on disk divided across the layers, with an allowance
 *      for the embedding and the LM head, which are not layers but are large.
 *
 * A layer is the unit of placement, so what is reported is the LARGEST layer
 * rather than the average: nodes are given contiguous runs, and sizing from
 * the average puts the tail of a mixture-of-experts model somewhere that
 * cannot hold it.
 */

const fs = require('fs');
const path = require('path');

/** Bytes one parameter occupies, by the dtype a config declares. */
const TORCH_DTYPE_BYTES = {
  float32: 4,
  float: 4,
  float64: 8,
  double: 8,
  float16: 2,
  half: 2,
  bfloat16: 2,
  int8: 1,
  uint8: 1,
  float8_e4m3fn: 1,
  float8_e5m2: 1
};

/** Tensor names that belong to a numbered transformer layer. */
const LAYER_PATTERNS = [
  /\.layers\.(\d+)\./, // llama, mistral, qwen, gemma, phi3
  /\.h\.(\d+)\./, // gpt2, gpt-neox, falcon
  /\.blocks\.(\d+)\./, // mpt, some vision towers
  /\.block\.(\d+)\./, // t5
  /\.layer\.(\d+)\./ // bert-style
];

function layerIndexOf(tensorName) {
  for (const pattern of LAYER_PATTERNS) {
    const match = pattern.exec(tensorName);
    if (match) return Number(match[1]);
  }
  return null;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

/**
 * Layer count from a config, including the nested configs that multimodal
 * checkpoints use. Only the text tower is sharded - the vision tower is small
 * and stays with the embedding.
 */
function layerCountFrom(config) {
  if (!config || typeof config !== 'object') return 0;
  const direct =
    config.num_hidden_layers ??
    config.n_layer ??
    config.n_layers ??
    config.num_layers ??
    config.num_decoder_layers;
  if (Number(direct) > 0) return Number(direct);

  for (const key of ['text_config', 'llm_config', 'language_config', 'decoder']) {
    const nested = layerCountFrom(config[key]);
    if (nested > 0) return nested;
  }
  return 0;
}

/** The text tower's config, which is what the layer numbers refer to. */
function textConfig(config) {
  if (!config) return {};
  if (Number(config.num_hidden_layers ?? config.n_layer ?? 0) > 0) return config;
  for (const key of ['text_config', 'llm_config', 'language_config', 'decoder']) {
    if (config[key] && layerCountFrom(config[key]) > 0) return config[key];
  }
  return config;
}

/**
 * Read one safetensors file's header and return { tensorName: bytes }.
 *
 * Opens the file, reads the 8-byte length and then the JSON header, and closes
 * it again. A 40 GB checkpoint costs a few kilobytes of reading.
 */
function safetensorsHeader(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const lengthBuffer = Buffer.alloc(8);
    if (fs.readSync(fd, lengthBuffer, 0, 8, 0) !== 8) return null;

    // Little-endian u64. Header lengths are kilobytes, so reading the low 32
    // bits and requiring the high ones to be zero is exact here and avoids
    // BigInt arithmetic for a number that can never need it.
    const low = lengthBuffer.readUInt32LE(0);
    const high = lengthBuffer.readUInt32LE(4);
    if (high !== 0 || low <= 0 || low > 200 * 1024 * 1024) return null;

    const headerBuffer = Buffer.alloc(low);
    if (fs.readSync(fd, headerBuffer, 0, low, 8) !== low) return null;
    const header = JSON.parse(headerBuffer.toString('utf8'));

    const sizes = {};
    for (const [name, meta] of Object.entries(header)) {
      if (name === '__metadata__' || !meta || !Array.isArray(meta.data_offsets)) continue;
      const [start, end] = meta.data_offsets;
      const bytes = Number(end) - Number(start);
      if (Number.isFinite(bytes) && bytes > 0) sizes[name] = bytes;
    }
    return sizes;
  } catch (_) {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (_) {
        /* already closed */
      }
    }
  }
}

/** Every layer's exact byte count, from the checkpoint's own headers. */
function layerBytesFromSafetensors(dir, files) {
  const perLayer = new Map();
  let nonLayerBytes = 0;
  let sawAny = false;

  for (const file of files) {
    const sizes = safetensorsHeader(path.join(dir, file));
    if (!sizes) continue;
    sawAny = true;
    for (const [name, bytes] of Object.entries(sizes)) {
      const index = layerIndexOf(name);
      if (index === null) {
        nonLayerBytes += bytes;
        continue;
      }
      perLayer.set(index, (perLayer.get(index) || 0) + bytes);
    }
  }

  if (!sawAny || perLayer.size === 0) return null;

  const values = [...perLayer.values()];
  return {
    layers: perLayer.size,
    // The largest layer, not the mean: a node is handed a contiguous run and
    // has to hold the biggest layer in it.
    bytesPerLayer: Math.max(...values),
    meanBytesPerLayer: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
    nonLayerBytes,
    source: 'safetensors-header'
  };
}

/**
 * Which quantisation a checkpoint declares, if any.
 *
 * Reported because it decides how a node can load its share. Quantised weights
 * are stored beside per-tensor scales that only the quantiser knows how to
 * apply, so a node cannot read its layers out of the file one tensor at a
 * time - it has to build the whole model and keep the part it was given, which
 * costs the memory of the entire checkpoint on every machine. That is worth
 * knowing before a 27B is spread over two laptops, not after.
 */
function quantMethod(config) {
  const quant = config.quantization_config;
  if (!quant || typeof quant !== 'object') return null;
  return String(quant.quant_method || (quant.load_in_4bit ? '4bit' : '') || (quant.load_in_8bit ? '8bit' : '') || 'quantised');
}

/** Bytes per parameter, from the dtype or quantisation a config declares. */
function bytesPerParam(config) {
  const quant = config.quantization_config || {};
  if (Number(quant.bits) > 0) return Number(quant.bits) / 8;
  if (quant.load_in_4bit) return 0.5;
  if (quant.load_in_8bit) return 1;
  const dtype = String(config.torch_dtype || config.dtype || 'float16').toLowerCase();
  return TORCH_DTYPE_BYTES[dtype] || 2;
}

/**
 * One layer's size computed from the declared widths.
 *
 * Attention: q, k, v and o. k and v are narrower whenever the model uses
 * grouped-query attention, which every recent architecture does - treating
 * them as full width overstates a 70B model's layer by gigabytes.
 * MLP: gate, up and down for a gated activation (the llama family), two
 * matrices otherwise.
 */
function layerBytesFromConfig(config) {
  const text = textConfig(config);
  const hidden = Number(text.hidden_size || text.n_embd || text.d_model || 0);
  const layers = layerCountFrom(text);
  if (!hidden || !layers) return null;

  const heads = Number(text.num_attention_heads || text.n_head || 0) || 1;
  const kvHeads = Number(text.num_key_value_heads ?? text.num_kv_heads ?? heads) || heads;
  const headDim = Number(text.head_dim || 0) || Math.floor(hidden / heads);
  const intermediate =
    Number(text.intermediate_size || text.ffn_dim || text.n_inner || 0) || hidden * 4;

  const attention =
    hidden * heads * headDim + // q
    2 * hidden * kvHeads * headDim + // k, v
    heads * headDim * hidden; // o

  const activation = String(text.hidden_act || text.activation_function || '').toLowerCase();
  const gated = /silu|swiglu|geglu|swish/.test(activation) || text.intermediate_size != null;
  const mlp = (gated ? 3 : 2) * hidden * intermediate;

  // Experts multiply the MLP. A mixture-of-experts layer holds every expert's
  // weights even though a token only visits two of them.
  const experts = Number(text.num_local_experts || text.num_experts || 0) || 1;

  const params = attention + mlp * experts;
  return {
    layers,
    bytesPerLayer: Math.ceil(params * bytesPerParam(text)),
    source: 'config-arithmetic'
  };
}

/** Every weights file in the directory, and their total size. */
function weightFiles(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch (_) {
    return { safetensors: [], other: [], totalBytes: 0 };
  }

  const safetensors = entries.filter((f) => /\.safetensors$/i.test(f));
  const other = entries.filter((f) => /\.(bin|pt|pth|gguf)$/i.test(f));
  let totalBytes = 0;
  for (const file of [...safetensors, ...other]) {
    try {
      totalBytes += fs.statSync(path.join(dir, file)).size;
    } catch (_) {
      /* a file that vanished mid-scan is not a total */
    }
  }
  return { safetensors, other, totalBytes };
}

/**
 * Describe a model directory well enough to place it.
 *
 * Returns { layers, bytesPerLayer, totalBytes, source, ... }, or throws with a
 * message saying which of the two numbers could not be established and where
 * it looked. It never guesses silently: a placement built on a guess fails at
 * load time, on somebody else's machine.
 */
function describeModel(modelDir) {
  if (!modelDir || !fs.existsSync(modelDir)) {
    throw new Error(
      `${modelDir || 'the model'} is not on this machine, so its layer sizes cannot be read`
    );
  }

  const config = readJson(path.join(modelDir, 'config.json'));
  const { safetensors, other, totalBytes } = weightFiles(modelDir);

  if (!config) {
    // A GGUF directory is the common case here, and it carries no config.json
    // by design - the metadata lives inside the .gguf file. Saying which kind
    // of checkpoint this is beats reporting a missing file as if it had been
    // lost.
    if (other.some((f) => /\.gguf$/i.test(f))) {
      throw new Error(
        `${path.basename(modelDir)} is a GGUF checkpoint. Sharding across nodes works on ` +
          'transformers checkpoints (config.json plus safetensors); load a GGUF model on ' +
          'this machine instead, where it can spill into system RAM.'
      );
    }
    throw new Error(
      `No readable config.json in ${modelDir}. Placement needs the layer count from the ` +
        "model's own config."
    );
  }

  const declaredLayers = layerCountFrom(config);

  // 1. Exact, from the checkpoint's headers.
  if (safetensors.length) {
    const measured = layerBytesFromSafetensors(modelDir, safetensors);
    if (measured && measured.bytesPerLayer > 0) {
      return {
        ...measured,
        // Trust the config's count over the tensor names when they disagree: a
        // sharded checkpoint missing a file would otherwise report fewer
        // layers than the model has and be placed with a hole in it.
        layers: declaredLayers || measured.layers,
        measuredLayers: measured.layers,
        totalBytes,
        dtype: String(config.torch_dtype || config.dtype || ''),
        quantization: quantMethod(config),
        complete: !declaredLayers || measured.layers === declaredLayers
      };
    }
  }

  // 2. Arithmetic from the declared widths.
  const computed = layerBytesFromConfig(config);
  if (computed && computed.bytesPerLayer > 0) {
    return {
      ...computed,
      totalBytes,
      dtype: String(config.torch_dtype || ''),
      complete: true
    };
  }

  // 3. Divide what is on disk, allowing for the embedding and the LM head.
  //    Two layers' worth is about the size of that pair at usual vocabularies.
  if (declaredLayers > 0 && totalBytes > 0) {
    return {
      layers: declaredLayers,
      bytesPerLayer: Math.ceil(totalBytes / (declaredLayers + 2)),
      totalBytes,
      source: 'disk-size',
      complete: true
    };
  }

  throw new Error(
    `Could not work out the layer size of ${path.basename(modelDir)}: config.json declares ` +
      `${declaredLayers || 'no'} layers and the directory holds ` +
      `${safetensors.length + other.length} weights files. Placement needs both numbers, and ` +
      'guessing either one produces an assignment that does not fit.'
  );
}

module.exports = { describeModel, layerCountFrom, safetensorsHeader };
