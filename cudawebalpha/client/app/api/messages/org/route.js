import { NextResponse } from 'next/server';
import {
  listConversations,
  openDirect,
  sendMessage,
  listMessages,
  socketUrl,
  registerChatFile,
  resolveAttachmentSource
} from '@/lib/messaging/alphaweb';

export const dynamic = 'force-dynamic';

/**
 * The internet side of Messages.
 *
 * The LAN transport is unchanged and still primary: enrolled cudawebDC nodes
 * on the same network talk directly to each other. This route is the secondary
 * path for members who are not reachable that way, and it runs entirely over
 * outbound TLS to alphaweb - nothing here opens a port.
 *
 * The bearer token is taken from the request rather than stored here, so this
 * route holds no credential of its own and can only ever act as the signed-in
 * user.
 */

function tokenFrom(request) {
  const header = request.headers.get('authorization') || '';
  return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
}

/** Not signed in is an ordinary state, not a server fault. */
function authProblem(error) {
  return NextResponse.json(
    { conversations: [], error: error.message, code: error.code || 'NO_AUTH' },
    { status: error.code === 'NO_AUTH' ? 200 : 502 }
  );
}

export async function GET(request) {
  const token = tokenFrom(request);
  const { searchParams } = new URL(request.url);
  const conversationId = searchParams.get('conversationId');

  try {
    // Where the bytes for an attachment can be fetched from. Answers with the
    // peers holding a copy - there is no server-side copy, so an empty list
    // means the file is currently unreachable, not that it is missing.
    if (searchParams.get('action') === 'resolve-attachment') {
      const resolved = await resolveAttachmentSource(
        token,
        searchParams.get('attachmentId'),
        searchParams.get('peerId') || '',
        searchParams.get('variant') || 'original'
      );
      return NextResponse.json(resolved);
    }

    if (conversationId) {
      const { messages, hasMore } = await listMessages(token, conversationId);
      return NextResponse.json({ messages, hasMore });
    }
    const conversations = await listConversations(token);
    return NextResponse.json({ conversations, socketUrl: socketUrl(token) });
  } catch (error) {
    if (error.code === 'NO_AUTH') return authProblem(error);
    console.error('alphaweb member-chat failed:', String(error));
    return NextResponse.json({ conversations: [], error: error.message }, { status: 502 });
  }
}

export async function POST(request) {
  const token = tokenFrom(request);

  try {
    const body = await request.json();

    // Open a direct conversation with an org member.
    if (body.action === 'open-direct') {
      const conversation = await openDirect(token, body.userId);
      return NextResponse.json({ conversation });
    }

    // Register attachment metadata first: a message references files by id,
    // so the rows have to exist before the message is created.
    if (body.action === 'register-file') {
      const file = await registerChatFile(token, {
        filename: body.filename,
        size: body.size,
        contentType: body.contentType,
        contentHash: body.contentHash,
        peerId: body.peerId
      });
      return NextResponse.json({ file });
    }

    if (!body.conversationId) {
      return NextResponse.json({ error: 'conversationId is required' }, { status: 400 });
    }

    const message = await sendMessage(token, body.conversationId, {
      content: body.content || '',
      fileIds: body.fileIds || [],
      clientMessageId: body.clientMessageId
    });
    return NextResponse.json({ message });
  } catch (error) {
    if (error.code === 'NO_AUTH') {
      return NextResponse.json({ error: error.message, code: 'NO_AUTH' }, { status: 401 });
    }
    console.error('alphaweb member-chat send failed:', String(error));
    return NextResponse.json({ error: error.message }, { status: 502 });
  }
}
