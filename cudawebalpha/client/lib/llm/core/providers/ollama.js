import BaseClient from './base.js';
import { createOllama } from 'ollama-ai-provider';
const { getStopTokensForModel } = require('./stop-tokens.js');

class OllamaClient extends BaseClient {
  constructor(config) {
    super(config);
    this.ollama = createOllama({
      baseURL: this.endpoint,
      apiKey: this.apiKey
    });
  }

  _getModel() {
    return this.ollama(this.model);
  }

  /**
   * 获取本地可用的模型列表
   * @returns {Promise<Array>} 返回模型列表
   */
  async getModels() {
    try {
      const response = await fetch(this.endpoint + '/tags');
      const data = await response.json();
      // 处理响应，提取模型名称
      if (data && data.models) {
        return data.models.map(model => ({
          name: model.name,
          modified_at: model.modified_at,
          size: model.size
        }));
      }
      return [];
    } catch (error) {
      console.error('Fetch error:', error);
    }
  }

  async chatStreamAPI(messages, options) {
    const model = this._getModel();
    const modelName = typeof model === 'function' ? model.modelName : this.model;

    // Get model-specific repetition penalty (higher for Qwen and fine-tuned to reduce repetition)
    const modelNameLower = (modelName || '').toLowerCase();
    const isQwen = modelNameLower.includes('qwen');
    const isKnownFamily = /qwen|tinyllama|zephyr|phi|gemma|llama|mistral|mixtral/.test(modelNameLower);
    const defaultRepeatPenalty = isQwen ? 1.3 : (isKnownFamily ? 1.15 : 1.2); // Slightly higher for unknown/fine-tuned
    const repeatPenalty = options.repeat_penalty ||
                         options.repetition_penalty ||
                         this.modelConfig.repeat_penalty ||
                         this.modelConfig.repetition_penalty ||
                         defaultRepeatPenalty;

    // Get stop tokens for this model (shared with Local HF (CUDA))
    const stopTokens = options.stop || getStopTokensForModel(modelName);

    // Cap max tokens by default; allow caller override for JSON/CoT tasks
    const defaultCap = isQwen ? 512 : 2048;
    const rawMax = options.max_tokens ||
                   options.num_predict ||
                   this.modelConfig.max_tokens ||
                   this.modelConfig.num_predict ||
                   (isQwen ? 512 : 1024);
    const callerSetMax = options.max_tokens !== undefined || options.num_predict !== undefined;
    const numPredict = callerSetMax ? Math.min(rawMax, 4096) : Math.min(rawMax, defaultCap);

    // 构建符合 Ollama API 的请求数据
    const payload = {
      model: modelName,
      messages: this._convertJson(messages),
      stream: true, // 开启流式输出
      options: {
        // Lower temperature for Qwen and for unknown/fine-tuned models (short, relevant answers)
        temperature: isQwen
          ? (options.temperature ?? 0.5)
          : (options.temperature ?? (isKnownFamily ? this.modelConfig.temperature : 0.6)),
        top_p: options.top_p || this.modelConfig.top_p,
        num_predict: numPredict,
        repeat_penalty: repeatPenalty,
        // Add repeat_last_n to penalize recent tokens more (helps break loops)
        repeat_last_n: isQwen ? 64 : 32
      }
    };

    // Add stop sequences if available
    if (stopTokens && stopTokens.length > 0) {
      payload.stop = stopTokens;
    }

    if (this.endpoint.endsWith('/api')) {
      this.endpoint = this.endpoint.slice(0, -4);
    }

    try {
      // 发起流式请求
      // Include signal for cancellation support
      const fetchOptions = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      };
      
      // Add signal if provided in options
      if (options && options.signal) {
        fetchOptions.signal = options.signal;
      }
      
      const response = await fetch(`${this.endpoint.endsWith('/') ? this.endpoint : `${this.endpoint}/`}api/chat`, fetchOptions);

      if (!response.ok) {
        const errorText = await response.text();
        let errorMessage = errorText;
        try {
          const errJson = JSON.parse(errorText);
          if (errJson && typeof errJson.error === 'string') errorMessage = errJson.error;
        } catch (_) { /* use raw text */ }
        // Ollama returns "model failed to load" when it can't load the model at inference time (e.g. OOM, corrupt GGUF)
        if (errorMessage && (errorMessage.includes('model failed to load') || errorMessage.includes('resource limitations') || errorMessage.includes('internal error'))) {
          errorMessage = [
            'Ollama could not load this model when starting the chat. Common causes:',
            '• Not enough RAM – close other apps or use a smaller quantization (e.g. convert to Q4 instead of F16).',
            '• Corrupt or incompatible GGUF – try converting the model to GGUF again.',
            '• Check Ollama logs: run "ollama serve" in a terminal or see Ollama\'s log output for details.'
          ].join(' ');
        }
        throw new Error(errorMessage);
      }

      if (!response.body) {
        throw new Error('The response has no readable stream');
      }

      // 处理原始数据流，实现思维链的流式输出
      const reader = response.body.getReader();
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();

      // 创建一个新的可读流
      const newStream = new ReadableStream({
        async start(controller) {
          let buffer = '';
          let isThinking = false; // 当前是否在输出思维链模式
          let pendingReasoning = null; // 等待输出的思维链

          // 输出文本内容
          const sendContent = text => {
            if (!text) return;

            // 如果正在输出思维链，需要先关闭思维链标签
            if (isThinking) {
              controller.enqueue(encoder.encode('</think>'));
              isThinking = false;
            }

            controller.enqueue(encoder.encode(text));
          };

          // 流式输出思维链
          const sendReasoning = text => {
            if (!text) return;

            // 如果还没有开始思维链输出，需要先添加思维链标签
            if (!isThinking) {
              controller.enqueue(encoder.encode('<think>'));
              isThinking = true;
            }

            controller.enqueue(encoder.encode(text));
          };

          try {
            while (true) {
              // Check if request was cancelled
              if (options && options.signal && options.signal.aborted) {
                try {
                  await reader.cancel();
                } catch (e) {
                  // Ignore cancel errors
                }
                controller.close();
                break;
              }

              const { done, value } = await reader.read();

              if (done) {
                // 流结束时，如果还在思维链模式，关闭标签
                if (isThinking) {
                  controller.enqueue(encoder.encode('</think>'));
                }
                controller.close();
                break;
              }

              // 解析数据块
              const chunk = decoder.decode(value, { stream: true });
              buffer += chunk;

              // 处理数据行
              let boundary = buffer.indexOf('\n');
              while (boundary !== -1) {
                const line = buffer.substring(0, boundary).trim();
                buffer = buffer.substring(boundary + 1);

                if (line) {
                  try {
                    // 解析JSON数据
                    const jsonData = JSON.parse(line);
                    const deltaContent = jsonData.message?.content;
                    const deltaReasoning = jsonData.message?.thinking;

                    // 如果有思维链内容，则实时流式输出
                    if (deltaReasoning) {
                      sendReasoning(deltaReasoning);
                    }

                    // 如果有正文内容也实时输出
                    if (deltaContent !== undefined && deltaContent !== null) {
                      sendContent(deltaContent);
                    }
                  } catch (e) {
                    // 忽略 JSON 解析错误
                    console.error('解析响应数据出错:', e);
                  }
                }

                boundary = buffer.indexOf('\n');
              }
            }
          } catch (error) {
            // Don't treat abort errors as real errors
            if (error.name === 'AbortError' || (options && options.signal && options.signal.aborted)) {
              // Close thinking tag if needed
              if (isThinking) {
                try {
                  controller.enqueue(encoder.encode('</think>'));
                } catch (e) {
                  // Ignore errors
                }
              }
              controller.close();
              return;
            }
            
            console.error('处理数据流时出错:', error);
            // 如果出错时正在输出思维链，要关闭思维链标签
            if (isThinking) {
              try {
                controller.enqueue(encoder.encode('</think>'));
              } catch (e) {
                console.error('关闭思维链标签出错:', e);
              }
            }
            controller.error(error);
          }
        }
      });

      // 最终返回响应流
      return new Response(newStream, {
        headers: {
          'Content-Type': 'text/plain', // 纯文本格式
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        }
      });
    } catch (error) {
      console.error('流式API调用出错:', error);
      throw error;
    }
  }
}

module.exports = OllamaClient;
