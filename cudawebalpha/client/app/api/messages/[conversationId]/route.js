import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureMessagingTables } from '@/lib/messaging/schema';

export const dynamic = 'force-dynamic';

/** Message history for one conversation, oldest first. Marks it read. */
export async function GET(request, { params }) {
  try {
    await ensureMessagingTables();
    const { conversationId } = params;

    const conversation = await db.conversations.findUnique({ where: { id: conversationId } });
    if (!conversation) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }

    const messages = await db.messages.findMany({
      where: { conversationId },
      orderBy: { createAt: 'asc' }
    });

    if (conversation.unreadCount > 0) {
      await db.conversations.update({ where: { id: conversationId }, data: { unreadCount: 0 } });
    }

    return NextResponse.json({
      conversation,
      messages: messages.map(m => ({
        ...m,
        attachments: safeParseAttachments(m.attachments)
      }))
    });
  } catch (error) {
    console.error('Failed to load conversation:', String(error));
    return NextResponse.json({ error: error.message || 'Failed to load conversation' }, { status: 500 });
  }
}

/** Attachments are stored as JSON text; a malformed value must not 500 the thread. */
function safeParseAttachments(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}
