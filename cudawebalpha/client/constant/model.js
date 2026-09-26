export const MODEL_PROVIDERS = [
  {
    id: 'ollama',
    name: 'Ollama (local)',
    defaultEndpoint: 'http://127.0.0.1:11434/api',
    // Left empty on purpose: the provider enumerates /api/tags at runtime, so
    // hardcoding here would only ever go stale against the user's pulls.
    defaultModels: []
  },
  {
    id: 'localhf',
    name: 'Local HF (CUDA)',
    // Served in-process by python/services/cuda_llm_worker.py, not over HTTP.
    defaultEndpoint: '',
    defaultModels: []
  },
  {
    id: 'cudawebdc',
    name: 'cudawebDC cluster',
    // The app's own OpenAI-compatible endpoint, not the gateway on 31331.
    //
    // Both speak the same protocol, and this one does two things the gateway
    // cannot do for itself: it serves a model loaded on this machine alone as
    // readily as one spread across the cluster, and it tells the gateway which
    // coordinator this machine belongs to. Pointed straight at 31331, a
    // member's generation would ask that member's own idle coordinator, which
    // knows about exactly one node.
    defaultEndpoint: 'http://127.0.0.1:1717/api/cudawebdc/v1/',
    defaultModels: []
  },
  {
    id: 'linkdout',
    name: 'LinkdOut server',
    // The model a LinkdOut server is running, wherever its machines are. The
    // app resolves which server from the model id, so this endpoint is the
    // same on every machine and needs no per-server configuration.
    defaultEndpoint: 'http://127.0.0.1:1717/api/linkdout/v1/',
    defaultModels: []
  },
  {
    id: 'pair',
    name: 'NVIDIA PAIR (router)',
    // PAIR's OpenAI-compatible facade on this machine (the LM Studio slot).
    // Its Ollama facade is 11434, which the Ollama provider already uses -
    // with PAIR installed that address routes across the PAIR cluster too.
    defaultEndpoint: 'http://127.0.0.1:1234/v1/',
    defaultModels: []
  },
  {
    id: 'openai',
    name: 'OpenAI',
    defaultEndpoint: 'https://api.openai.com/v1/',
    defaultModels: ['gpt-4o', 'gpt-4o-mini', 'o1-mini']
  },
  {
    id: 'siliconcloud',
    name: '硅基流动',
    defaultEndpoint: 'https://api.siliconflow.cn/v1/',
    defaultModels: [
      'deepseek-ai/DeepSeek-R1',
      'deepseek-ai/DeepSeek-V3',
      'Qwen/Qwen3-8B',
      'meta-llama/Llama-3.3-70B-Instruct'
    ]
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    defaultEndpoint: 'https://api.deepseek.com/v1/',
    defaultModels: ['deepseek-chat', 'deepseek-reasoner']
  },
  {
    id: '302ai',
    name: '302.AI',
    defaultEndpoint: 'https://api.302.ai/v1/',
    defaultModels: ['Doubao-pro-128k', 'deepseek-r1', 'kimi-latest', 'qwen-max']
  },
  {
    id: 'zhipu',
    name: '智谱AI',
    defaultEndpoint: 'https://open.bigmodel.cn/api/paas/v4/',
    defaultModels: ['glm-4-flash', 'glm-4-flashx', 'glm-4-plus', 'glm-4-long']
  },
  {
    id: 'Doubao',
    name: '火山引擎',
    defaultEndpoint: 'https://ark.cn-beijing.volces.com/api/v3/',
    defaultModels: []
  },
  {
    id: 'groq',
    name: 'Groq',
    defaultEndpoint: 'https://api.groq.com/openai',
    defaultModels: ['gemma2-9b-it', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant']
  },
  {
    id: 'grok',
    name: 'Grok',
    defaultEndpoint: 'https://api.x.ai/v1',
    defaultModels: ['Grok Beta']
  },
  {
    id: 'OpenRouter',
    name: 'OpenRouter',
    defaultEndpoint: 'https://openrouter.ai/api/v1/',
    defaultModels: [
      'google/gemma-3-27b-it:free',
      'meta-llama/llama-3.3-70b-instruct:free',
      'qwen/qwen3-8b:free'
    ]
  },
  {
    id: 'alibailian',
    name: '阿里云百炼',
    defaultEndpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModels: ['qwen-max-latest', 'qwen-max-2025-01-25']
  }
];

export const DEFAULT_MODEL_SETTINGS = {
  temperature: 0.7,
  maxTokens: 2048, // Lower default reduces long/irrelevant outputs (fine-tuned models); increase if needed
  topP: 0.9
};
