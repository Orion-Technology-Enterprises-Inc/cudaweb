import { getChunkContentsByNames } from '@/lib/db/chunks';
import { NextResponse } from 'next/server';

export async function POST(request, { params }) {
  try {
    const { projectId } = params;
    const { chunkNames } = await request.json();

    if (!chunkNames || !Array.isArray(chunkNames)) {
      return NextResponse.json({ error: 'chunkNames must be an array' }, { status: 400 });
    }

    const chunkContentMap = await getChunkContentsByNames(projectId, chunkNames);

    return NextResponse.json(chunkContentMap);
  } catch (error) {
    console.error('批量获取文本块内容失败:', error);
    return NextResponse.json({ error: 'Failed to load text chunk contents' }, { status: 500 });
  }
}
