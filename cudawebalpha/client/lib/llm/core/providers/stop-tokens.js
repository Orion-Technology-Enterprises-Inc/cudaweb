/**
 * Shared model-specific stop tokens for Ollama and Local HF (CUDA).
 * Keeps generation behavior consistent across providers.
 */

const DEFAULT_STOP_TOKENS = [
  '</s>',
  '<|endoftext|>',
  '<|im_end|>',
  '<|end|>',
  '\n\n### Response:',
  '\n\n### Instruction:',
  '\n\n\n'
];

/**
 * Get stop tokens based on model name/type.
 * Always returns at least default EOS tokens so fine-tuned/unknown models still stop.
 * @param {string} modelName - The model name (e.g. "qwen2.5-7b", "llama3")
 * @returns {Array<string>} Array of stop tokens
 */
function getStopTokensForModel(modelName) {
  const name = (modelName || '').toLowerCase();
  if (name.includes('qwen')) {
    return [
      '<|im_end|>',
      '<|im_start|>',
      'The answer is:',
      'You are a helpful assistant',
      ...DEFAULT_STOP_TOKENS
    ];
  }
  if (name.includes('tinyllama') || name.includes('zephyr')) {
    return ['</s>', '<|user|>', '<|assistant|>', ...DEFAULT_STOP_TOKENS];
  }
  if (name.includes('phi')) {
    return ['<|end|>', '<|user|>', '<|assistant|>', ...DEFAULT_STOP_TOKENS];
  }
  if (name.includes('gemma')) {
    return ['<end_of_turn>', '<start_of_turn>', ...DEFAULT_STOP_TOKENS];
  }
  if (name.includes('llama')) {
    return ['[INST]', '[/INST]', '<<SYS>>', '<</SYS>>', '</s>', ...DEFAULT_STOP_TOKENS];
  }
  if (name.includes('mistral') || name.includes('mixtral')) {
    return ['[INST]', '[/INST]', '</s>', ...DEFAULT_STOP_TOKENS];
  }
  return [...DEFAULT_STOP_TOKENS];
}

module.exports = { getStopTokensForModel, DEFAULT_STOP_TOKENS };
