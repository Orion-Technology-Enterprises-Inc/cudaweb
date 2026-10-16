/**
 * LLM API 统一调用工具类
 * 支持多种模型提供商：OpenAI、Ollama、智谱AI等
 * 支持普通输出和流式输出
 */
import { DEFAULT_MODEL_SETTINGS } from '@/constant/model';
import { extractThinkChain, extractAnswer } from '@/lib/llm/common/util';
const OllamaClient = require('./providers/ollama'); // 导入 OllamaClient
const OpenAIClient = require('./providers/openai'); // 导入 OpenAIClient
const ZhiPuClient = require('./providers/zhipu'); // 导入 ZhiPuClient
const OpenRouterClient = require('./providers/openrouter');
const AlibailianClient = require('./providers/alibailian'); // 导入 AlibailianClient
const { LocalHFClient, getOrCreateLocalHFClient } = require('./providers/localhf');

class LLMClient {
  /**
   * 创建 LLM 客户端实例
   * @param {Object} config - 配置信息
   * @param {string} config.provider - 提供商名称，如 'openai', 'ollama', 'zhipu' 等
   * @param {string} config.endpoint - API 端点，如 'https://api.openai.com/v1/'
   * @param {string} config.apiKey - API 密钥（如果需要）
   * @param {string} config.model - 模型名称，如 'gpt-3.5-turbo', 'llama2' 等
   * @param {number} config.temperature - 温度参数
   */
  constructor(config = {}) {
    // For Ollama models, use modelId (actual model name) over modelName (display name)
    // modelId is the actual identifier needed for API calls
    // modelName may be a user-friendly display name that won't work with the API
    const modelIdentifier = config.modelId || config.id || config.modelName || '';
    
    // Determine default repetition penalty based on model name (Qwen models need much higher penalty)
    const modelNameLower = modelIdentifier.toLowerCase();
    const isQwen = modelNameLower.includes('qwen');
    // Much higher repetition penalty for Qwen models to prevent loops (1.3 instead of 1.15)
    const defaultRepeatPenalty = isQwen ? 1.3 : 1.1;
    // Lower temperature and max tokens for Qwen to reduce repetition
    const defaultTemperature = isQwen ? 0.5 : DEFAULT_MODEL_SETTINGS.temperature;
    const defaultMaxTokens = isQwen ? 512 : DEFAULT_MODEL_SETTINGS.maxTokens;
    
    const resolvedProvider = (config.providerId || config.provider || 'openai').toLowerCase();
    this.config = {
      provider: resolvedProvider,
      endpoint: this._handleEndpoint(resolvedProvider, config.endpoint) || '',
      apiKey: config.apiKey || '',
      model: modelIdentifier,
      temperature: config.temperature || defaultTemperature,
      maxTokens: config.maxTokens || defaultMaxTokens,
      max_tokens: config.maxTokens || defaultMaxTokens,
      topP: config.topP !== undefined ? config.topP : DEFAULT_MODEL_SETTINGS.topP,
      top_p: config.topP !== undefined ? config.topP : DEFAULT_MODEL_SETTINGS.topP,
      repeat_penalty: config.repeat_penalty || config.repetition_penalty || defaultRepeatPenalty,
      repetition_penalty: config.repeat_penalty || config.repetition_penalty || defaultRepeatPenalty
    };
    if (config.topK !== undefined && config.topK !== 0) {
      this.config.topK = config.topK;
    }
    if (config.pythonPath !== undefined) this.config.pythonPath = config.pythonPath;
    if (config.localHfPythonPath !== undefined) this.config.localHfPythonPath = config.localHfPythonPath;

    if (resolvedProvider === 'localhf') {
      // Worker-backed: created lazily so the model is not loaded on construct.
      this.client = null;
    } else {
      this.client = this._createClient(resolvedProvider, this.config);
    }
    if (process.env.NODE_ENV === 'development' && typeof console !== 'undefined' && console.debug) {
      console.debug('[LLMClient] provider=', resolvedProvider, 'model=', this.config.model);
    }
  }

  /**
   * 兼容之前版本的用户配置
   */
  _handleEndpoint(provider, endpoint) {
    if (provider.toLowerCase() === 'ollama') {
      if (endpoint.endsWith('v1/') || endpoint.endsWith('v1')) {
        return endpoint.replace('v1', 'api');
      }
    }
    if (endpoint.includes('/chat/completions')) {
      return endpoint.replace('/chat/completions', '');
    }
    return endpoint;
  }

  _createClient(provider, config) {
    const clientMap = {
      ollama: OllamaClient,
      openai: OpenAIClient,
      siliconflow: OpenAIClient,
      deepseek: OpenAIClient,
      zhipu: ZhiPuClient,
      openrouter: OpenRouterClient,
      alibailian: AlibailianClient,
      localhf: LocalHFClient,
      // The cluster speaks the OpenAI protocol, so it needs no client of its
      // own - but naming it here means a typo in a provider id falls back to
      // OpenAI rather than silently becoming the cluster.
      cudawebdc: OpenAIClient,
      pair: OpenAIClient,
      // The PAIR relay's loopback endpoint speaks OpenAI too (docs/PAIR_RELAY.md).
      'pair-relay': OpenAIClient
    };
    const ClientClass = clientMap[provider.toLowerCase()] || OpenAIClient;
    return new ClientClass(config);
  }

  async _callClientMethod(method, ...args) {
    const provider = (this.config.provider || 'openai').toLowerCase();
    if (provider === 'localhf' && !this.client) {
      this.client = await getOrCreateLocalHFClient(this.config);
    }
    try {
      return await this.client[method](...args);
    } catch (error) {
      console.error(`${this.config.provider} API 调用出错:`, error);
      throw error;
    }
  }

  /**
   * 生成对话响应
   * @param {string|Array} prompt - 用户输入的提示词或对话历史
   * @param {Object} options - 可选参数
   * @returns {Promise<Object>} 返回模型响应
   */
  async chat(prompt, options = {}) {
    const messages = Array.isArray(prompt) ? prompt : [{ role: 'user', content: prompt }];
    options = {
      ...this.config,
      ...options
    };
    return this._callClientMethod('chat', messages, options);
  }

  /**
   * 流式生成对话响应
   * @param {string|Array} prompt - 用户输入的提示词或对话历史
   * @param {Object} options - 可选参数
   * @returns {ReadableStream} 返回可读流
   */
  /**
   * 纯API流式生成对话响应
   * @param {string|Array} prompt - 用户输入的提示词或对话历史
   * @param {Object} options - 可选参数
   * @returns {Response} 返回原生Response对象
   */
  async chatStreamAPI(prompt, options = {}) {
    const messages = Array.isArray(prompt) ? prompt : [{ role: 'user', content: prompt }];
    options = {
      ...this.config,
      ...options
    };
    // Preserve signal if provided for cancellation support
    if (options.signal) {
      // Signal will be passed through to provider
    }
    return this._callClientMethod('chatStreamAPI', messages, options);
  }

  /**
   * 流式生成对话响应
   * @param {string|Array} prompt - 用户输入的提示词或对话历史
   * @param {Object} options - 可选参数
   * @returns {ReadableStream} 返回可读流
   */
  async chatStream(prompt, options = {}) {
    const messages = Array.isArray(prompt) ? prompt : [{ role: 'user', content: prompt }];
    options = {
      ...this.config,
      ...options
    };
    return this._callClientMethod('chatStream', messages, options);
  }

  // 获取模型响应（始终返回字符串，供 extractJsonFromLLMOutput 等使用）
  async getResponse(prompt, options = {}) {
    const llmRes = await this.chat(prompt, options);
    const raw = llmRes.text ?? llmRes.response?.messages ?? '';
    if (typeof raw === 'string') return raw;
    if (Array.isArray(raw)) {
      return raw.map(m => m.content ?? m.text ?? '').filter(Boolean).join('\n');
    }
    return raw != null ? String(raw) : '';
  }

  // 提取答案和思维链
  extractAnswerAndCOT(llmRes) {
    let answer = llmRes.text || '';
    let cot = llmRes.reasoning || '';
    if ((answer && answer.startsWith('<think>')) || answer.startsWith('<thinking>')) {
      cot = extractThinkChain(answer);
      answer = extractAnswer(answer);
    } else if (
      llmRes?.response?.body?.choices?.length > 0 &&
      llmRes.response.body.choices[0].message.reasoning_content
    ) {
      if (llmRes.response.body.choices[0].message.reasoning_content) {
        cot = llmRes.response.body.choices[0].message.reasoning_content;
      }
      if (llmRes.response.body.choices[0].message.content) {
        answer = llmRes.response.body.choices[0].message.content;
      }
    }
    if (answer.startsWith('\n\n')) {
      answer = answer.slice(2);
    }
    if (cot.endsWith('\n\n')) {
      cot = cot.slice(0, -2);
    }
    return { answer, cot };
  }

  async getResponseWithCOT(prompt, options = {}) {
    const llmRes = await this.chat(prompt, options);
    return this.extractAnswerAndCOT(llmRes);
  }

  /**
   * 视觉模型响应（处理图片和文本）
   * @param {string} prompt - 提示词/问题
   * @param {string} base64Image - base64 编码的图片数据
   * @param {string|Object} mimeTypeOrOptions - MIME 类型或可选参数对象
   * @param {Object} options - 可选参数（当第三个参数是 mimeType 时使用）
   * @returns {Promise<Object>} 返回模型响应
   */
  async getVisionResponse(prompt, base64Image, mimeType = 'image/jpeg') {
    // 构建包含图片的消息
    const messages = [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: prompt
          },
          {
            type: 'image_url',
            image_url: {
              url: base64Image.startsWith('data:') ? base64Image : `data:${mimeType};base64,${base64Image}`
            }
          }
        ]
      }
    ];
    const llmRes = await this._callClientMethod('chat', messages, {});
    return this.extractAnswerAndCOT(llmRes);
  }
}

module.exports = LLMClient;
