import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ensureMessagingTables } from '@/lib/messaging/schema';
import { listPeers, findPeer, deliverToPeer } from '@/lib/messaging/peers';

export const dynamic = 'force-dynamic';

/**
 * Conversation list, merged with currently discoverable peers.
 *
 * A peer with no history yet still appears, so a conversation can be started
 * without needing one to already exist. A conversation whose peer is not in
 * the coordinator's list still appears too, marked offline - history should
 * not vanish because cudawebDC happens to be stopped.
 */
export async function GET() {
  try {
    await ensureMessagingTables();
    const [conversations, { peers, error: peerError }] = await Promise.all([
      db.conversations.findMany({ orderBy: { lastActivity: 'desc' } }),
      listPeers()
    ]);

    const byNodeId = new Map(conversations.map(c => [c.peerNodeId, c]));
    const merged = [];

    for (const peer of peers) {
      const existing = byNodeId.get(peer.nodeId);
      byNodeId.delete(peer.nodeId);
      merged.push({
        id: existing?.id || null,
        peerNodeId: peer.nodeId,
        peerName: peer.name,
        peerAddress: peer.address,
        reachable: Boolean(peer.address),
        online: peer.online,
        lastMessage: existing?.lastMessage || '',
        lastActivity: existing?.lastActivity || null,
        unreadCount: existing?.unreadCount || 0
      });
    }

    // Conversations whose peer is not currently listed.
    for (const rest of byNodeId.values()) {
      merged.push({
        id: rest.id,
        peerNodeId: rest.peerNodeId,
        peerName: rest.peerName || rest.peerNodeId,
        peerAddress: rest.peerAddress,
        reachable: false,
        online: false,
        lastMessage: rest.lastMessage,
        lastActivity: rest.lastActivity,
        unreadCount: rest.unreadCount
      });
    }

    merged.sort((a, b) => new Date(b.lastActivity || 0) - new Date(a.lastActivity || 0));
    return NextResponse.json({ conversations: merged, peerError });
  } catch (error) {
    console.error('Failed to list conversations:', String(error));
    return NextResponse.json({ error: error.message || 'Failed to list conversations' }, { status: 500 });
  }
}

/**
 * Send a message directly to a peer.
 *
 * The row is written before the send is attempted and updated with the
 * outcome, so a failed delivery leaves a visible message marked failed rather
 * than disappearing. With a direct transport an offline peer simply cannot be
 * reached, and that has to read as a delivery failure, not a silent drop.
 */
export async function POST(request) {
  try {
    await ensureMessagingTables();
    const { peerNodeId, body, attachments = [] } = await request.json();

    if (!peerNodeId) {
      return NextResponse.json({ error: 'peerNodeId is required' }, { status: 400 });
    }
    if (!String(body || '').trim() && attachments.length === 0) {
      return NextResponse.json({ error: 'Nothing to send' }, { status: 400 });
    }

    const { peer, error: peerError } = await findPeer(peerNodeId);

    const conversation = await db.conversations.upsert({
      where: { peerNodeId },
      create: {
        peerNodeId,
        peerName: peer?.name || peerNodeId,
        peerAddress: peer?.address || '',
        lastMessage: String(body || '').slice(0, 200),
        lastActivity: new Date()
      },
      update: {
        peerName: peer?.name || undefined,
        peerAddress: peer?.address || undefined,
        lastMessage: String(body || '').slice(0, 200),
        lastActivity: new Date()
      }
    });

    const message = await db.messages.create({
      data: {
        conversationId: conversation.id,
        direction: 'out',
        body: String(body || ''),
        attachments: JSON.stringify(attachments),
        status: 'pending'
      }
    });

    if (!peer) {
      const reason = peerError || `${peerNodeId} is not currently an approved, listed node.`;
      const failed = await db.messages.update({
        where: { id: message.id },
        data: { status: 'failed', error: reason }
      });
      return NextResponse.json({ message: failed, error: reason }, { status: 502 });
    }

    try {
      await deliverToPeer(peer, {
        messageId: message.id,
        body: String(body || ''),
        attachments,
        sentAt: new Date().toISOString()
      });
      const sent = await db.messages.update({
        where: { id: message.id },
        data: { status: 'sent' }
      });
      return NextResponse.json({ message: sent });
    } catch (deliveryError) {
      const failed = await db.messages.update({
        where: { id: message.id },
        data: { status: 'failed', error: String(deliveryError.message || deliveryError) }
      });
      return NextResponse.json(
        { message: failed, error: String(deliveryError.message || deliveryError) },
        { status: 502 }
      );
    }
  } catch (error) {
    console.error('Failed to send message:', String(error));
    return NextResponse.json({ error: error.message || 'Failed to send message' }, { status: 500 });
  }
}
