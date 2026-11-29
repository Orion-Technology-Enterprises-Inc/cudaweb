'use server';
import { db } from '@/lib/db/index';

const LOCALHF_PROVIDER = { id: 'localhf', name: 'Local HF (CUDA)', apiUrl: '' };

/**
 * The providers this app brings with it, as opposed to the ones somebody adds.
 *
 * They are backfilled into an existing database rather than only seeded into a
 * new one. A provider added in a later version would otherwise never appear
 * for anyone who had already run the app once: this table, not
 * constant/model.js, is what the model settings and dataset generation read.
 *
 * cudawebDC points at THIS app rather than at the gateway directly; that
 * indirection resolves which coordinator a model belongs to - see
 * app/api/cudawebdc/v1.
 */
const BUILT_IN_PROVIDERS = [
  LOCALHF_PROVIDER,
  {
    id: 'cudawebdc',
    name: 'cudawebDC cluster',
    apiUrl: 'http://127.0.0.1:1717/api/cudawebdc/v1/'
  },
  {
    // NVIDIA PAIR's OpenAI-compatible facade on THIS machine. PAIR accepts
    // plaintext only from loopback and carries the request to whichever
    // paired PC or DGX Spark has the model - including cudaweb engines.
    id: 'pair',
    name: 'NVIDIA PAIR (router)',
    apiUrl: 'http://127.0.0.1:1234/v1/'
  },
  {
    // Ollama models on PAIR machines on OTHER networks (e.g. over Tailscale),
    // which PAIR itself cannot route to. Requests are signed with this
    // machine's PAIR key and relayed by alphaweb/cudaweb on that machine.
    // Loopback only; see docs/PAIR_RELAY.md.
    id: 'pair-relay',
    name: 'NVIDIA PAIR (other networks)',
    apiUrl: 'http://127.0.0.1:1717/api/pair-relay/local/v1/'
  }
];

// Built-ins a later version removed. Dropped from existing databases so their
// dead endpoints stop appearing in model settings.
const RETIRED_PROVIDERS = ['linkdout'];

// Built-ins that shipped with Chinese display names. Renamed in place only
// while the stored name is still exactly the old default, so a name the user
// chose is never overwritten.
const RENAMED_PROVIDERS = [
  { id: 'siliconcloud', from: '硅基流动', to: 'SiliconFlow' },
  { id: 'zhipu', from: '智谱AI', to: 'Zhipu AI' },
  { id: 'Doubao', from: '火山引擎', to: 'Volcengine' },
  { id: 'alibailian', from: '阿里云百炼', to: 'Alibaba Cloud Bailian' }
];

export async function getLlmProviders() {
  try {
    let list = await db.llmProviders.findMany();
    if (list.length !== 0) {
      if (list.some(p => RETIRED_PROVIDERS.includes(p.id))) {
        await db.llmProviders.deleteMany({ where: { id: { in: RETIRED_PROVIDERS } } });
        list = list.filter(p => !RETIRED_PROVIDERS.includes(p.id));
      }
      const stale = RENAMED_PROVIDERS.filter(r => list.some(p => p.id === r.id && p.name === r.from));
      if (stale.length) {
        await Promise.all(
          stale.map(r => db.llmProviders.updateMany({ where: { id: r.id, name: r.from }, data: { name: r.to } }))
        );
        list = await db.llmProviders.findMany();
      }
      const have = new Set(list.map(p => p.id));
      const missing = BUILT_IN_PROVIDERS.filter(p => !have.has(p.id));
      if (missing.length) {
        await db.llmProviders.createMany({ data: missing });
        list = await db.llmProviders.findMany();
      }
      return list;
    }

    let data = [
      {
        id: 'ollama',
        name: 'Ollama',
        apiUrl: 'http://127.0.0.1:11434/api'
      },
      {
        id: 'openai',
        name: 'OpenAI',
        apiUrl: 'https://api.openai.com/v1/'
      },
      {
        id: 'siliconcloud',
        name: 'SiliconFlow',
        apiUrl: 'https://api.siliconflow.cn/v1/'
      },
      {
        id: 'deepseek',
        name: 'DeepSeek',
        apiUrl: 'https://api.deepseek.com/v1/'
      },
      {
        id: '302ai',
        name: '302.AI',
        apiUrl: 'https://api.302.ai/v1/'
      },
      {
        id: 'zhipu',
        name: 'Zhipu AI',
        apiUrl: 'https://open.bigmodel.cn/api/paas/v4/'
      },
      {
        id: 'Doubao',
        name: 'Volcengine',
        apiUrl: 'https://ark.cn-beijing.volces.com/api/v3/'
      },
      {
        id: 'groq',
        name: 'Groq',
        apiUrl: 'https://api.groq.com/openai'
      },
      {
        id: 'grok',
        name: 'Grok',
        apiUrl: 'https://api.x.ai'
      },
      {
        id: 'openRouter',
        name: 'OpenRouter',
        apiUrl: 'https://openrouter.ai/api/v1/'
      },
      {
        id: 'alibailian',
        name: 'Alibaba Cloud Bailian',
        apiUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1'
      },
      ...BUILT_IN_PROVIDERS
    ];
    await db.llmProviders.createMany({ data });
    return data;
  } catch (error) {
    console.error('Failed to get llmProviders in database');
    throw error;
  }
}
