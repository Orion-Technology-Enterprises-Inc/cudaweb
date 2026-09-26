import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureMessagingTables } from '@/lib/messaging/schema';
import { listPeers } from '@/lib/messaging/peers';

export const dynamic = 'force-dynamic';

/**
 * Inbound endpoint: where a peer delivers a message to this machine.
 *
 * The app's own HTTP server is the peer listener. It already binds every
 * interface, so a node on the LAN can reach it without a second server
 * process, and nothing has to be relayed through the coordinator.
 *
 * Only enrolled, approved nodes in this organization are accepted. The
 * coordinator's node list is the whitelist: a sender that is not on it is
 * refused. That is a deliberately modest trust model - it establishes that the
 * sender is a machine an admin approved into this swarm, not that a particular
 * person authored the message - and it is the same gate cudawebDC already uses
 * to decide which machines may join.
 */
export async function POST(request) {
  try {
    await ensureMessagingTables();
    const payload = await request.json();
    const senderNodeId = String(payload.senderNodeId || '').trim();

    if (!senderNodeId) {
      return NextResponse.json({ error: 'senderNodeId is required' }, { status: 400 });
    }

    const { peers, error: peerError } = await listPeers();
    if (peerError && peers.length === 0) {
      // Without the coordinator there is no way to tell an approved node from
      // anything else on the network, so nothing is accepted.
      return NextResponse.json(
        { error: `Cannot verify sender: ${peerError}` },
        { status: 503 }
      );
    }

    const sender = peers.find(p => p.nodeId === senderNodeId);
    if (!sender) {
      return NextResponse.json(
        { error: 'Sender is not an approved node in this organization' },
        { status: 403 }
      );
    }

    const body = String(payload.body || '');
    const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];

    const conversation = await db.conversations.upsert({
      where: { peerNodeId: senderNodeId },
      create: {
        peerNodeId: senderNodeId,
        peerName: sender.name,
        peerAddress: sender.address || '',
        lastMessage: body.slice(0, 200),
        lastActivity: new Date(),
        unreadCount: 1
      },
      update: {
        peerName: sender.name,
        peerAddress: sender.address || undefined,
        lastMessage: body.slice(0, 200),
        lastActivity: new Date(),
        unreadCount: { increment: 1 }
      }
    });

    const message = await db.messages.create({
      data: {
        conversationId: conversation.id,
        direction: 'in',
        body,
        attachments: JSON.stringify(attachments),
        status: 'sent'
      }
    });

    return NextResponse.json({ accepted: true, messageId: message.id });
  } catch (error) {
    console.error('Failed to accept inbound message:', String(error));
    return NextResponse.json({ error: error.message || 'Failed to accept message' }, { status: 500 });
  }
}
