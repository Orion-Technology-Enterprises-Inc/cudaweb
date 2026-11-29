import { getProject, getTaskConfig } from '@/lib/db/projects';
import { saveQuestions, saveQuestionsWithGaPair } from '@/lib/db/questions';

import LLMClient from '@/lib/llm/core/index';
import { extractJsonFromLLMOutput, isOutputEmptyAfterThinkStrip } from '@/lib/llm/common/util';

/** One-line prefix to discourage <think> output when model previously returned only empty think block */
const NO_THINK_PREFIX_EN = 'Important: Do not use <think> or </think>. Output only a JSON array; your first character must be [.\n\n';
const NO_THINK_PREFIX_ZH = '重要：不要使用 <think> 或 </think>。只输出一个 JSON 数组，且第一个字符必须是 [。\n\n';
import { getActiveGaPairsByFileId } from '@/lib/db/ga-pairs';
import { getAddLabelPrompt } from '@/lib/llm/prompts/addLabel';
import { getChunkById } from '@/lib/db/chunks';
import { getQuestionPrompt } from '@/lib/llm/prompts/question';
import { getTags } from '@/lib/db/tags';
import logger from '@/lib/util/logger';

/** Max tokens for JSON/CoT tasks so <think> + answer can complete (Ollama/Local HF (CUDA) parity). */
const MAX_TOKENS_JSON = 2048;

/**
 * 从数组元素中取问题文本（支持字符串或对象）
 */
function _getQuestionText(item) {
  if (item == null) return '';
  if (typeof item === 'string') return item;
  return (item.question ?? item.text ?? item.q ?? (typeof item.content === 'string' ? item.content : '')) || '';
}

/**
 * 随机移除问题中的问号
 * @param {Array} questions 问题列表（字符串数组或 { question, ... } 对象数组）
 * @param {Number} probability 移除概率(0-100)
 * @returns {Array} 处理后的问题列表（保持原形状：字符串数组或对象数组）
 */
function randomRemoveQuestionMark(questions, questionMaskRemovingProbability) {
  if (!questions || !Array.isArray(questions)) return questions ?? [];
  for (let i = 0; i < questions.length; i++) {
    const raw = questions[i];
    let text = _getQuestionText(raw);
    if (typeof text !== 'string') text = String(text ?? '');
    text = text.trimEnd();
    if (Math.random() * 100 < questionMaskRemovingProbability && (text.endsWith('?') || text.endsWith('？'))) {
      text = text.slice(0, -1);
    }
    if (typeof raw === 'string') {
      questions[i] = text;
    } else if (raw && typeof raw === 'object') {
      questions[i] = { ...raw, question: text };
    } else {
      questions[i] = text;
    }
  }
  return questions;
}

/**
 * 为指定文本块生成问题
 * @param {String} projectId 项目ID
 * @param {String} chunkId 文本块ID
 * @param {Object} options 选项
 * @param {String} options.model 模型名称
 * @param {String} options.language 语言(中文/en)
 * @param {Number} options.number 问题数量(可选)
 * @returns {Promise<Object>} 生成结果
 */
export async function generateQuestionsForChunk(projectId, chunkId, options) {
  try {
    const { model, language = '中文', number } = options;

    if (!model) {
      throw new Error('Model name is required');
    }

    // 并行获取文本块内容和项目配置
    const [chunk, taskConfig, project] = await Promise.all([
      getChunkById(chunkId),
      getTaskConfig(projectId),
      getProject(projectId)
    ]);

    if (!chunk) {
      throw new Error('Text chunk not found');
    }

    // 获取项目配置信息
    const { questionGenerationLength, questionMaskRemovingProbability = 60 } = taskConfig;
    const { globalPrompt, questionPrompt } = project;
    // 创建LLM客户端
    const llmClient = new LLMClient(model);
    // 生成问题的数量，如果未指定，则根据文本长度自动计算
    const questionNumber = number || Math.floor(chunk.content.length / questionGenerationLength);

    // 生成问题提示词（无 GA 时不传 activeGaPair）
    const prompt = await getQuestionPrompt(
      language,
      {
        text: chunk.content,
        number: questionNumber,
        activeGaPair: undefined
      },
      projectId
    );
    const questionPromptExists = !!(prompt && String(prompt).trim());
    logger.info(`[generateQuestionsForChunk] questionPromptExists=${questionPromptExists}`);

    let response = await llmClient.getResponse(prompt, { max_tokens: MAX_TOKENS_JSON });
    let originalQuestions = extractJsonFromLLMOutput(response);
    if (originalQuestions === undefined && isOutputEmptyAfterThinkStrip(response)) {
      const noThinkPrefix = language === '中文' || language === 'zh' ? NO_THINK_PREFIX_ZH : NO_THINK_PREFIX_EN;
      logger.warn('[generateQuestionsForChunk] response was only think block, retrying with no-think prefix');
      response = await llmClient.getResponse(noThinkPrefix + prompt, { max_tokens: MAX_TOKENS_JSON });
      originalQuestions = extractJsonFromLLMOutput(response);
    }
    const qExtractedCount = originalQuestions === undefined ? 'invalid' : (Array.isArray(originalQuestions) ? originalQuestions.length : 'non-array');
    const qLog = _responseLogSnippet(response);
    logger.info(`[generateQuestionsForChunk] question step responseLen=${qLog.len} extractedCount=${qExtractedCount} responseSnippet=${JSON.stringify(qLog.snippet)}`);
    if (originalQuestions === undefined) {
      logger.warn(`[generateQuestionsForChunk] extraction failed responseType=${typeof response} responseLen=${typeof response === 'string' ? response.length : 'n/a'}`);
    }

    const questions = randomRemoveQuestionMark(originalQuestions, questionMaskRemovingProbability);
    if (!questions || !Array.isArray(questions)) {
      throw new Error('Failed to generate questions');
    }

    if (questions.length === 0) {
      logger.warn('[generateQuestionsForChunk] questionsFromLLM=0, skipping label step');
      await saveQuestions(projectId, [], chunkId);
      return { chunkId, labelQuestions: [], total: 0 };
    }

    const tags = await getTags(projectId);
    const simplifiedTags = extractLabels(tags);
    const labelPrompt = await getAddLabelPrompt(
      language,
      {
        label: JSON.stringify(simplifiedTags),
        question: JSON.stringify(questions)
      },
      projectId
    );
    const labelPromptExists = !!(labelPrompt && String(labelPrompt).trim());
    const labelQuestions = await getLabelQuestionsWithRetry(llmClient, labelPrompt, MAX_TOKENS_JSON);

    // 保存问题到数据库
    await saveQuestions(projectId, labelQuestions, chunkId);

    logger.info(
      `[generateQuestionsForChunk] questionsFromLLM=${(originalQuestions && originalQuestions.length) || 0} labelQuestionsCount=${labelQuestions.length} questionPromptExists=${questionPromptExists} labelPromptExists=${labelPromptExists}`
    );

    // 返回生成的问题
    return {
      chunkId,
      labelQuestions,
      total: labelQuestions.length
    };
  } catch (error) {
    logger.error('生成问题时出错:', error);
    throw error;
  }
}

/**
 * 规范化问题列表，确保每项都有 question 字符串（避免 Prisma 报错 Argument `question` is missing）
 * Also ensures label is a string (Prisma schema expects String, not array)
 */
function normalizeQuestionsForSave(items) {
  if (!items || !Array.isArray(items)) return [];
  return items
    .map(item => {
      if (item == null) return { question: '', label: '' };
      if (typeof item === 'string') return { question: item.trim(), label: '' };
      const q = item.question ?? item.label ?? item.text ?? item.q ?? '';
      // Ensure label is a string (LLM may return array like ["Other"])
      let label = item.label ?? '';
      if (Array.isArray(label)) {
        label = label.join(', ');
      }
      return { ...item, question: typeof q === 'string' ? q : String(q || ''), label };
    })
    .filter(item => item.question != null && String(item.question).trim() !== '');
}

function _responseLogSnippet(response, maxLen = 120) {
  const raw = typeof response === 'string' ? response : String(response ?? '');
  const snippet = raw.length > maxLen ? raw.slice(0, maxLen) + '...' : raw;
  return { len: raw.length, snippet };
}

/**
 * Run the add-label LLM step with a single retry if the response is not valid JSON.
 * Uses lower temperature for more deterministic label matching (helps small models).
 * @returns {Promise<Array>} Normalized label questions (empty array if both attempts fail).
 */
async function getLabelQuestionsWithRetry(llmClient, labelPrompt, maxTokens = MAX_TOKENS_JSON) {
  const modelName = llmClient?.config?.model ?? 'unknown';
  const provider = llmClient?.config?.provider ?? 'unknown';
  const promptLen = typeof labelPrompt === 'string' ? labelPrompt.length : 0;
  const promptPrefix = typeof labelPrompt === 'string' ? labelPrompt.slice(0, 200).replace(/\s+/g, ' ') : '';
  logger.info(
    `[Label step] model=${modelName} provider=${provider} promptLen=${promptLen} promptPrefix=${JSON.stringify(promptPrefix + (promptLen > 200 ? '...' : ''))}`
  );

  const labelOptions = {
    max_tokens: maxTokens,
    temperature: 0.35
  };
  let labelResponse = await llmClient.getResponse(labelPrompt, labelOptions);
  let parsed = extractJsonFromLLMOutput(labelResponse);
  const extractedCount = parsed === undefined ? 'invalid' : (Array.isArray(parsed) ? parsed.length : 'non-array');
  const { len: responseLen, snippet: responseSnippet } = _responseLogSnippet(labelResponse);
  const responseHead = typeof labelResponse === 'string' ? labelResponse.slice(0, 400) : '';
  const responseTail = typeof labelResponse === 'string' && labelResponse.length > 500 ? labelResponse.slice(-200) : '';
  logger.info(
    `[Label step] responseLen=${responseLen} extractedCount=${extractedCount} responseSnippet=${JSON.stringify(responseSnippet)}`
  );
  if (process.env.DEBUG_LABEL_STEP === '1' || (parsed === undefined && responseLen > 0)) {
    logger.info(
      `[Label step debug] responseHead=${JSON.stringify(responseHead)} responseTail=${JSON.stringify(responseTail)}`
    );
  }

  if (parsed === undefined) {
    const useNoThinkPrompt = isOutputEmptyAfterThinkStrip(labelResponse);
    const retryPrompt = useNoThinkPrompt ? NO_THINK_PREFIX_EN + labelPrompt : labelPrompt;
    if (useNoThinkPrompt) logger.info('Label step response was only think block; retrying with no-think prefix');
    else logger.info('Label step returned invalid JSON; retrying once with higher max_tokens');
    labelResponse = await llmClient.getResponse(retryPrompt, {
      ...labelOptions,
      max_tokens: Math.min(maxTokens + 512, 4096)
    });
    parsed = extractJsonFromLLMOutput(labelResponse);
    const retryExtractedCount = parsed === undefined ? 'invalid' : (Array.isArray(parsed) ? parsed.length : 'non-array');
    const retryLog = _responseLogSnippet(labelResponse);
    logger.info(
      `[Label step retry] responseLen=${retryLog.len} extractedCount=${retryExtractedCount} responseSnippet=${JSON.stringify(retryLog.snippet)}`
    );
    if (parsed === undefined) {
      logger.warn(
        `[Label step] failed after retry responseLen=${retryLog.len} snippet=${JSON.stringify(retryLog.snippet)}`
      );
    }
  }
  return normalizeQuestionsForSave(parsed);
}

function extractLabels(data) {
  if (!Array.isArray(data)) {
    return [];
  }

  return data.map(item => {
    const result = {
      label: item.label
    };

    if (Array.isArray(item.child) && item.child.length > 0) {
      result.child = extractLabels(item.child);
    }

    return result;
  });
}

/**
 * 为指定文本块生成问题（支持GA增强）
 * @param {String} projectId 项目ID
 * @param {String} chunkId 文本块ID
 * @param {Object} options 选项
 * @param {String} options.model 模型名称
 * @param {String} options.language 语言(中文/en)
 * @param {Number} options.number 问题数量(可选)
 * @param {Boolean} options.enableGaExpansion 是否启用GA扩展生成
 * @returns {Promise<Object>} 生成结果
 */
export async function generateQuestionsForChunkWithGA(projectId, chunkId, options) {
  try {
    const { model, language = '中文', number } = options;

    if (!model) {
      throw new Error('Model name is required');
    }

    // 并行获取文本块内容和项目配置
    const [chunk, taskConfig] = await Promise.all([getChunkById(chunkId), getTaskConfig(projectId)]);

    if (!chunk) {
      throw new Error('Text chunk not found');
    }

    // 获取项目配置信息
    const { questionGenerationLength, questionMaskRemovingProbability = 60 } = taskConfig;

    // 检查是否有可用的GA pairs并且启用GA扩展
    let activeGaPairs = [];
    let useGaExpansion = false;

    if (chunk.fileId) {
      try {
        activeGaPairs = await getActiveGaPairsByFileId(chunk.fileId);
        useGaExpansion = activeGaPairs.length > 0;
        logger.info(`检查到 ${activeGaPairs.length} 个激活的GA pairs，${useGaExpansion ? '启用' : '不启用'}GA扩展生成`);
      } catch (error) {
        logger.warn(`获取GA pairs失败，使用标准生成: ${error.message}`);
        useGaExpansion = false;
      }
    }

    // 创建LLM客户端
    const llmClient = new LLMClient(model);

    // 计算基础问题数量
    const baseQuestionNumber = number || Math.floor(chunk.content.length / questionGenerationLength);

    let allGeneratedQuestions = [];
    let totalExpectedQuestions = baseQuestionNumber;

    if (useGaExpansion) {
      // GA扩展模式：为每个GA pair生成基础数量的问题
      totalExpectedQuestions = baseQuestionNumber * activeGaPairs.length;
      logger.info(
        `GA扩展模式：将生成${baseQuestionNumber} 基础问题 × ${activeGaPairs.length} GA pairs = ${totalExpectedQuestions}个总问题`
      );

      // 为每个GA pair生成问题
      const gaPairsCount = activeGaPairs.length;
      for (let gaIndex = 0; gaIndex < activeGaPairs.length; gaIndex++) {
        const gaPair = activeGaPairs[gaIndex];
        const loopIndex = gaIndex + 1;
        const activeGaPair = {
          genre: `${gaPair.genreTitle}: ${gaPair.genreDesc}`,
          audience: `${gaPair.audienceTitle}: ${gaPair.audienceDesc}`,
          active: gaPair.isActive
        };

        // 生成问题提示词
        const prompt = await getQuestionPrompt(
          language,
          {
            text: chunk.content,
            number: baseQuestionNumber,
            activeGaPair: activeGaPair
          },
          projectId
        );
        const questionPromptExists = !!(prompt && String(prompt).trim());
        logger.info(`[GA loop ${loopIndex}/${gaPairsCount}] gaPair=${gaPair.genreTitle}+${gaPair.audienceTitle} questionPromptExists=${questionPromptExists}`);

        let response = await llmClient.getResponse(prompt, { max_tokens: MAX_TOKENS_JSON });
        let originalQuestions = extractJsonFromLLMOutput(response);
        if (originalQuestions === undefined && isOutputEmptyAfterThinkStrip(response)) {
          const noThinkPrefix = language === '中文' || language === 'zh' ? NO_THINK_PREFIX_ZH : NO_THINK_PREFIX_EN;
          logger.warn(`[GA loop ${loopIndex}/${gaPairsCount}] response was only think block, retrying with no-think prefix`);
          response = await llmClient.getResponse(noThinkPrefix + prompt, { max_tokens: MAX_TOKENS_JSON });
          originalQuestions = extractJsonFromLLMOutput(response);
        }
        const qExtractedCount = originalQuestions === undefined ? 'invalid' : (Array.isArray(originalQuestions) ? originalQuestions.length : 'non-array');
        const qLog = _responseLogSnippet(response);
        logger.info(`[GA loop ${loopIndex}/${gaPairsCount}] question step responseLen=${qLog.len} extractedCount=${qExtractedCount} responseSnippet=${JSON.stringify(qLog.snippet)}`);
        if (originalQuestions === undefined) {
          logger.warn(`[GA loop ${loopIndex}/${gaPairsCount}] extraction failed responseType=${typeof response} responseLen=${typeof response === 'string' ? response.length : 'n/a'}`);
        }

        if (!originalQuestions || !Array.isArray(originalQuestions)) {
          logger.warn(`[GA loop ${loopIndex}/${gaPairsCount}] GA pair ${gaPair.genreTitle}+${gaPair.audienceTitle} 生成问题解析失败，跳过 questionsFromLLM=0`);
          continue;
        }
        if (originalQuestions.length === 0) {
          logger.warn(`[GA loop ${loopIndex}/${gaPairsCount}] GA pair ${gaPair.genreTitle}+${gaPair.audienceTitle} questionsFromLLM=0, skipping label step`);
          continue;
        }
        const questions = randomRemoveQuestionMark(originalQuestions, questionMaskRemovingProbability);

        // 为这批问题添加标签
        const tags = extractLabels(await getTags(projectId));
        const labelPrompt = await getAddLabelPrompt(
          language,
          {
            label: JSON.stringify(tags),
            question: JSON.stringify(questions)
          },
          projectId
        );
        const labelPromptExists = !!(labelPrompt && String(labelPrompt).trim());
        const labelQuestions = await getLabelQuestionsWithRetry(llmClient, labelPrompt, MAX_TOKENS_JSON);

        // 保存问题到数据库（关联GA pair）
        await saveQuestionsWithGaPair(projectId, labelQuestions, chunkId, gaPair.id);

        allGeneratedQuestions.push(
          ...labelQuestions.map(q => ({
            ...q,
            gaPairId: gaPair.id,
            gaPairInfo: `${gaPair.genreTitle}+${gaPair.audienceTitle}`
          }))
        );

        logger.info(
          `[GA loop ${loopIndex}/${gaPairsCount}] gaPair=${gaPair.genreTitle}+${gaPair.audienceTitle} questionsFromLLM=${originalQuestions.length} labelQuestionsCount=${labelQuestions.length} questionPromptExists=${questionPromptExists} labelPromptExists=${labelPromptExists}`
        );
      }
    } else {
      // 标准模式：使用原有逻辑
      logger.info(`[标准模式] 生成 ${baseQuestionNumber} 个问题`);

      const prompt = await getQuestionPrompt(
        language,
        {
          text: chunk.content,
          number: baseQuestionNumber
        },
        projectId
      );
      const questionPromptExists = !!(prompt && String(prompt).trim());
      logger.info(`[标准模式] questionPromptExists=${questionPromptExists}`);

      let response = await llmClient.getResponse(prompt, { max_tokens: MAX_TOKENS_JSON });
      let originalQuestions = extractJsonFromLLMOutput(response);
      if (originalQuestions === undefined && isOutputEmptyAfterThinkStrip(response)) {
        const noThinkPrefix = language === '中文' || language === 'zh' ? NO_THINK_PREFIX_ZH : NO_THINK_PREFIX_EN;
        logger.warn('[标准模式] response was only think block (no JSON), retrying once with no-think prefix');
        response = await llmClient.getResponse(noThinkPrefix + prompt, { max_tokens: MAX_TOKENS_JSON });
        originalQuestions = extractJsonFromLLMOutput(response);
      }
      const qExtractedCount = originalQuestions === undefined ? 'invalid' : (Array.isArray(originalQuestions) ? originalQuestions.length : 'non-array');
      const qLog = _responseLogSnippet(response);
      logger.info(`[标准模式] question step responseLen=${qLog.len} extractedCount=${qExtractedCount} responseSnippet=${JSON.stringify(qLog.snippet)}`);
      if (originalQuestions === undefined) {
        logger.warn(`[标准模式] extraction failed responseType=${typeof response} responseLen=${typeof response === 'string' ? response.length : 'n/a'}`);
      }

      const questions = randomRemoveQuestionMark(originalQuestions, questionMaskRemovingProbability);

      if (!questions || !Array.isArray(questions)) {
        throw new Error('Failed to generate questions');
      }

      let labelPromptExists = false;
      let labelQuestions = [];

      if (questions.length === 0) {
        logger.warn('[标准模式] questionsFromLLM=0, skipping label step');
        await saveQuestions(projectId, [], chunkId);
      } else {
        // 添加标签
        const tags = extractLabels(await getTags(projectId));
        const labelPrompt = await getAddLabelPrompt(
          language,
          {
            label: JSON.stringify(tags),
            question: JSON.stringify(questions)
          },
          projectId
        );
        labelPromptExists = !!(labelPrompt && String(labelPrompt).trim());
        labelQuestions = await getLabelQuestionsWithRetry(llmClient, labelPrompt, MAX_TOKENS_JSON);

        // 保存问题到数据库（不关联GA pair）
        await saveQuestions(projectId, labelQuestions, chunkId);
      }

      allGeneratedQuestions = labelQuestions;
      logger.info(
        `[标准模式] questionsFromLLM=${(originalQuestions && originalQuestions.length) || 0} labelQuestionsCount=${labelQuestions.length} questionPromptExists=${questionPromptExists} labelPromptExists=${labelPromptExists}`
      );
    }

    // 返回生成的问题
    return {
      chunkId,
      questions: allGeneratedQuestions,
      total: allGeneratedQuestions.length,
      expectedTotal: totalExpectedQuestions,
      gaExpansionUsed: useGaExpansion,
      gaPairsCount: activeGaPairs.length
    };
  } catch (error) {
    logger.error('GA增强问题生成时出错:', error);
    throw error;
  }
}

export default {
  generateQuestionsForChunk,
  generateQuestionsForChunkWithGA
};
