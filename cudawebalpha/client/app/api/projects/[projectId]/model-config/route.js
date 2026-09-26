import { NextResponse } from 'next/server';
import { createInitModelConfig, getModelConfigByProjectId, saveModelConfig } from '@/lib/db/model-config';
import { DEFAULT_MODEL_SETTINGS, MODEL_PROVIDERS } from '@/constant/model';
import { getProject } from '@/lib/db/projects';

/**
 * Endpoints that were correct once and are not any more, by provider.
 *
 * A project stores the endpoint it was created with, so changing a provider's
 * default in constant/model.js only reaches NEW projects. Every project made
 * before the change keeps pointing at the old address for ever, and the
 * symptom is not an error - it is a model list that comes back empty and a
 * model name that "is not recognised" when generation runs.
 *
 * cudawebDC is the case in hand: projects were created against the gateway on
 * 31331, which serves a model only when one is placed ACROSS the cluster. A
 * model loaded on this machine alone is invisible there, while the app's own
 * endpoint serves both.
 */
const SUPERSEDED_ENDPOINTS = {
  cudawebdc: {
    from: [
      'http://127.0.0.1:31331/v1/',
      'http://127.0.0.1:31331/v1',
      'http://localhost:31331/v1/',
      'http://localhost:31331/v1'
    ],
    to: 'http://127.0.0.1:1717/api/cudawebdc/v1/'
  }
};

/**
 * Move stored endpoints on when a provider's address has changed.
 *
 * Only exact matches of a known-superseded default are rewritten, so an
 * endpoint someone typed themselves is never touched.
 */
async function migrateSupersededEndpoints(configs) {
  const updated = [];
  for (const config of configs) {
    const rule = SUPERSEDED_ENDPOINTS[(config.providerId || '').toLowerCase()];
    const endpoint = (config.endpoint || '').trim();
    if (rule && rule.from.includes(endpoint)) {
      try {
        const saved = await saveModelConfig({ ...config, endpoint: rule.to });
        console.log(
          `[model-config] moved ${config.providerId} from ${endpoint} to ${rule.to}`
        );
        updated.push(saved);
        continue;
      } catch (err) {
        console.error('[model-config] could not migrate endpoint:', String(err));
      }
    }
    updated.push(config);
  }
  return updated;
}

// 获取模型配置列表
export async function GET(request, { params }) {
  try {
    const { projectId } = params;
    // 验证项目 ID
    if (!projectId) {
      return NextResponse.json({ error: 'The project ID cannot be empty' }, { status: 400 });
    }
    let modelConfigList = await getModelConfigByProjectId(projectId);
    if (!modelConfigList || modelConfigList.length === 0) {
      let insertModelConfigList = [];
      MODEL_PROVIDERS.forEach(item => {
        let data = {
          projectId: projectId,
          providerId: item.id,
          providerName: item.name,
          endpoint: item.defaultEndpoint,
          apiKey: '',
          modelId: item.defaultModels.length > 0 ? item.defaultModels[0] : '',
          modelName: item.defaultModels.length > 0 ? item.defaultModels[0] : '',
          type: 'text',
          temperature: DEFAULT_MODEL_SETTINGS.temperature,
          maxTokens: DEFAULT_MODEL_SETTINGS.maxTokens,
          topK: 0,
          topP: DEFAULT_MODEL_SETTINGS.topP,
          status: 1
        };
        insertModelConfigList.push(data);
      });
      modelConfigList = await createInitModelConfig(insertModelConfigList);
    }
    modelConfigList = await migrateSupersededEndpoints(modelConfigList);

    let project = await getProject(projectId);
    return NextResponse.json({ data: modelConfigList, defaultModelConfigId: project.defaultModelConfigId });
  } catch (error) {
    console.error('Error obtaining model configuration:', String(error));
    return NextResponse.json({ error: 'Failed to obtain model configuration' }, { status: 500 });
  }
}

// 保存模型配置
export async function POST(request, { params }) {
  try {
    const { projectId } = params;

    // 验证项目 ID
    if (!projectId) {
      return NextResponse.json({ error: 'The project ID cannot be empty' }, { status: 400 });
    }
    // 获取请求体
    const modelConfig = await request.json();

    // 验证请求体
    if (!modelConfig) {
      return NextResponse.json({ error: 'The model configuration cannot be empty ' }, { status: 400 });
    }
    modelConfig.projectId = projectId;
    if (!modelConfig.modelId) {
      modelConfig.modelId = modelConfig.modelName;
    }
    const res = await saveModelConfig(modelConfig);

    return NextResponse.json(res);
  } catch (error) {
    console.error('Error updating model configuration:', String(error));
    return NextResponse.json({ error: 'Failed to update model configuration' }, { status: 500 });
  }
}
