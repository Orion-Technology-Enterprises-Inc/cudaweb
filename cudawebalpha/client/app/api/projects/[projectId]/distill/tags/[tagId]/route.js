import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

/**
 * 更新标签接口
 */
export async function PUT(request, { params }) {
  try {
    const { projectId, tagId } = params;

    // 验证参数
    if (!projectId || !tagId) {
      return NextResponse.json({ error: 'Project ID and tag ID are required' }, { status: 400 });
    }

    const { label } = await request.json();

    if (!label || !label.trim()) {
      return NextResponse.json({ error: 'Tag name is required' }, { status: 400 });
    }

    // 检查标签是否存在
    const existingTag = await db.tags.findUnique({
      where: { id: tagId }
    });

    if (!existingTag) {
      return NextResponse.json({ error: 'Tag not found' }, { status: 404 });
    }

    // 检查项目ID是否匹配
    if (existingTag.projectId !== projectId) {
      return NextResponse.json({ error: 'You do not have permission to edit this tag' }, { status: 403 });
    }

    // 检查新标签名称是否已存在（同级标签）
    const duplicateTag = await db.tags.findFirst({
      where: {
        projectId,
        label: label.trim(),
        parentId: existingTag.parentId,
        id: { not: tagId }
      }
    });

    if (duplicateTag) {
      return NextResponse.json({ error: 'A sibling tag with this name already exists' }, { status: 400 });
    }

    // 更新标签
    const updatedTag = await db.tags.update({
      where: { id: tagId },
      data: { label: label.trim() }
    });

    return NextResponse.json(updatedTag);
  } catch (error) {
    console.error('[标签编辑] 更新标签失败:', String(error));
    return NextResponse.json({ error: error.message || 'Failed to update tag' }, { status: 500 });
  }
}
