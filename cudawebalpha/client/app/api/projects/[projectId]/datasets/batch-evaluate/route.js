/**
 * 批量数据集评估任务API
 * 创建批量评估数据集质量的异步任务
 */

import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { processTask } from '@/lib/services/tasks/index';

/**
 * 创建批量数据集评估任务
 */
export async function POST(request, { params }) {
  try {
    const { projectId } = params;
    const { model, language = 'zh-CN' } = await request.json();

    if (!projectId) {
      return NextResponse.json({ success: false, message: 'Project ID is required' }, { status: 400 });
    }

    if (!model || !model.modelName) {
      return NextResponse.json({ success: false, message: 'Model configuration is required' }, { status: 400 });
    }

    // #region agent log
    const batchEvalTaskData = {
      projectId,
      taskType: 'dataset-evaluation',
      status: 0, // 初始状态: 处理中
      modelInfo: JSON.stringify(model),
      language: language || 'zh-CN',
      detail: '',
      totalCount: 0,
      note: 'Preparing batch dataset evaluation...',
      completedCount: 0
    };
    // #endregion
    // 创建批量评估任务
    const newTask = await db.task.create({
      data: batchEvalTaskData
    });

    // 异步处理任务
    processTask(newTask.id).catch(err => {
      console.error(`批量评估任务启动失败: ${newTask.id}`, String(err));
    });

    return NextResponse.json({
      success: true,
      message: 'Batch evaluation task created',
      data: { taskId: newTask.id }
    });
  } catch (error) {
    // #region agent log
    // #endregion
    console.error('创建批量评估任务失败:', error);
    return NextResponse.json({ success: false, message: `Failed to create task: ${error.message}` }, { status: 500 });
  }
}
