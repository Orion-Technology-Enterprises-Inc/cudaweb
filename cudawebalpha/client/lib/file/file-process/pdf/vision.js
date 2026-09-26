import convertPrompt from './prompt/pdfToMarkdown';
import convertPromptEn from './prompt/pdfToMarkdownEn';
import { getProjectRoot } from '@/lib/db/base';
import { getTaskConfig } from '@/lib/db/projects';
import fs from 'fs';
import path from 'path';
import reTitlePrompt from './prompt/optimalTitle';
import reTitlePromptEn from './prompt/optimalTitleEn';
import { savePdfAsImages } from '@/lib/util/file';
import { getMimeType } from '@/lib/util/image';

const LLMClient = require('@/lib/llm/core');

/**
 * Providers that run on this machine and have no API key to offer.
 *
 * The cloud path below hands `apiKey`, `baseUrl` and `model` to pdf2md-js,
 * which talks OpenAI over HTTP. A locally loaded Hugging Face model has none
 * of those, so a local vision model (SmolVLM2, PaddleOCR-VL) selected for PDF
 * parsing was rejected outright with "this model has no api key configured" -
 * there was no way to use one at all.
 */
const LOCAL_PROVIDERS = new Set(['localhf', 'ollama']);

function isLocalProvider(model) {
  const provider = String(model.providerId || model.provider || '').toLowerCase();
  if (LOCAL_PROVIDERS.has(provider)) return true;
  // A self-hosted OpenAI-compatible endpoint still needs the cloud path; only
  // treat it as local when it is genuinely one of our in-process runners.
  return false;
}

/**
 * Parse a PDF with a model running on this machine.
 *
 * Each page is rasterised and handed to the vision model as an image, and the
 * markdown it returns is concatenated in page order. That is the same shape
 * the cloud path produces, so everything downstream - splitting, chunking,
 * dataset generation - is unchanged.
 */
async function localVisionProcessing({ filePath, projectPath, fileName, model, prompt, options }) {
  const { updateTask, task, message } = options;
  const baseCompleted = task ? task.completedCount : 0;

  const pageDir = path.join(projectPath, 'files', `.pages_${Date.now()}`);
  const client = new LLMClient(model);

  try {
    const imagePaths = await savePdfAsImages(filePath, pageDir, 2);
    console.log(`local vision strategy: rendered ${imagePaths.length} page(s) from ${fileName}`);

    const sections = [];
    for (let i = 0; i < imagePaths.length; i++) {
      const imagePath = imagePaths[i];
      const base64 = fs.readFileSync(imagePath).toString('base64');
      const { answer } = await client.getVisionResponse(prompt, base64, getMimeType(imagePath));
      sections.push((answer || '').trim());

      if (updateTask && task && task.id && message) {
        message.current.processedPage = i + 1;
        message.stepInfo = `processing ${fileName} ${i + 1}/${imagePaths.length} pages`;
        await updateTask(task.id, {
          completedCount: baseCompleted + i + 1,
          detail: JSON.stringify(message)
        });
      }
    }

    const markdown = sections.filter(Boolean).join('\n\n');
    if (!markdown.trim()) {
      throw new Error(
        `${model.modelName || model.modelId} returned no text for any page of ${fileName}. ` +
          'Check that the selected model is a vision model and that it loaded successfully.'
      );
    }

    const outputFile = path.join(projectPath, 'files', fileName.replace(/\.([^.]*)$/, '') + '.md');
    fs.writeFileSync(outputFile, markdown);
    console.log(`local vision strategy: wrote ${markdown.length} chars to ${outputFile}`);

    return { success: true };
  } finally {
    // Page renders are a means to an end; they are not part of the project.
    fs.rmSync(pageDir, { recursive: true, force: true });
  }
}

export async function visionProcessing(projectId, fileName, options = {}) {
  try {
    const { updateTask, task, message } = options;

    let taskCompletedCount = task.completedCount;

    console.log('executing vision conversion strategy......');

    // 获取项目路径
    const projectRoot = await getProjectRoot();
    const projectPath = path.join(projectRoot, projectId);
    const filePath = path.join(projectPath, 'files', fileName);

    // 获取项目配置
    const taskConfig = await getTaskConfig(projectId);

    const model = task.vsionModel;

    if (!model) {
      throw new Error('please check if pdf conversion vision model is configured');
    }

    if (model.type !== 'vision') {
      throw new Error(
        `${model.modelName}(${model.providerName}) this model is not a vision model, please check [model configuration]`
      );
    }

    const convert = task.language === 'en' ? convertPromptEn : convertPrompt;
    const reTitle = task.language === 'en' ? reTitlePromptEn : reTitlePrompt;

    // A model loaded on this machine has no API key and no HTTP endpoint to
    // call, so it takes a different route: render the pages here and pass each
    // one to the model in-process.
    if (isLocalProvider(model)) {
      console.log(`vision strategy: using local provider ${model.providerId} for ${fileName}`);
      return await localVisionProcessing({
        filePath,
        projectPath,
        fileName,
        model,
        prompt: convert(),
        options
      });
    }

    if (!model.apiKey) {
      throw new Error(
        `${model.modelName}(${model.providerName}) this model has no api key configured, please check [model configuration]`
      );
    }

    //创建临时文件夹分割不同任务产生的临时图片文件，防止同时读写一个文件夹，导致内容出错
    const config = {
      pdfPath: filePath,
      outputDir: path.join(projectPath, 'files'),
      apiKey: model.apiKey,
      model: model.modelId,
      baseUrl: model.endpoint,
      useFullPage: true,
      verbose: false,
      concurrency: taskConfig.visionConcurrencyLimit,
      prompt: convert(),
      textPrompt: reTitle(),
      onProgress: async ({ current, total, taskStatus }) => {
        if (updateTask && task.id) {
          message.current.processedPage = current;
          message.stepInfo = `processing ${fileName} ${current}/${total} pages progress: ${(current / total) * 100}% `;
          await updateTask(task.id, {
            completedCount: taskCompletedCount + current,
            detail: JSON.stringify(message)
          });
        }
      }
    };

    console.log('vision strategy: starting pdf file processing');

    // Report "starting" so UI shows activity before first page completes (vision can be slow)
    if (updateTask && task.id) {
      message.current.processedPage = 0;
      message.stepInfo = `Starting vision conversion for ${fileName} (0/${message.current.totalPage} pages)...`;
      await updateTask(task.id, {
        completedCount: taskCompletedCount,
        detail: JSON.stringify(message)
      });
    }

    const { parsePdf } = await import('pdf2md-js');
    await parsePdf(filePath, config);

    //转换结束
    return { success: true };
  } catch (error) {
    console.error('vision strategy processing error:', error);
    throw error;
  }
}

export default {
  visionProcessing
};
