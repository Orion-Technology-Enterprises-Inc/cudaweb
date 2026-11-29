import { NextResponse } from 'next/server';
import { evaluateDataset } from '@/lib/services/datasets/evaluation';

/**
 * 评估单个数据集的质量
 */
export async function POST(request, { params }) {
  try {
    const { projectId, datasetId } = params;
    const { model, language = 'zh-CN' } = await request.json();

    if (!projectId || !datasetId) {
      return NextResponse.json({ success: false, message: 'Project ID and dataset ID are required' }, { status: 400 });
    }

    if (!model) {
      return NextResponse.json({ success: false, message: 'Model configuration is required' }, { status: 400 });
    }

    // 使用评估服务进行数据集评估
    const result = await evaluateDataset(projectId, datasetId, model, language);

    if (!result.success) {
      return NextResponse.json({ success: false, message: result.error }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: 'Dataset evaluation complete',
      data: result.data
    });
  } catch (error) {
    console.error('数据集评估失败:', error);
    return NextResponse.json({ success: false, message: `Evaluation failed: ${error.message}` }, { status: 500 });
  }
}
