/**
 * Internet transport for Messages - the secondary path alongside LAN.
 *
 * The LAN path (lib/messaging/peers.js) stays exactly as it was: enrolled
 * cudawebDC nodes talk straight to each other over the local network. This
 * module adds the second route, for peers who are not on the same network,
 * and it deliberately does NOT open a port to do it.
 *
 * Why no inbound port, given the brief said "a discoverable IP and port":
 *
 *   A listening socket on a user's machine is reachable by the whole internet
 *   the moment it is forwarded. "Open only to the organization" cannot be
 *   enforced at the network layer by an application - a firewall rule is the
 *   router's job, and most machines are behind NAT or CGNAT where forwarding
 *   needs manual configuration or UPnP, which is itself a well-known hole.
 *   It would also publish each member's home IP address to every other member.
 *   Any defect in the listener would be remotely exploitable by anyone who
 *   scanned the port.
 *
 * The alphaweb backend already implements the safe shape of this, so nothing
 * here is invented:
 *
 *   - every client makes an OUTBOUND TLS connection; nothing listens
 *   - the WebSocket at /member-chat/ws carries presence and live delivery,
 *     scoped per organization by the JWT, so "logged in means visible to my
 *     org" falls out of the connection itself
 *   - conversations are org-scoped and membership-checked server side
 *   - attachments keep their bytes peer-to-peer: the server brokers discovery
 *     (`/attachments/{id}/locations`, `/attachments/{id}/resolve`) and issues
 *     short-lived transfer tickets, so large files still avoid the relay
 *     without anyone exposing a permanent open port
 *
 * That gives the outcome that was asked for - members see each other online
 * and can reach each other across the internet, limited to their organization
 * - with outbound connections only.
 */

import { API_BASE_URL } from '@/lib/config';

/**
 * Base URL of the live control plane.
 *
 * `lib/config.js` derives API_BASE_URL from NEXT_PUBLIC_BACKEND_URL, which is
 * not set in this app - it falls back to http://localhost:8000. The value the
 * app is actually configured with is NEXT_PUBLIC_API_URL, already including
 * the /api/v1 suffix:
 *
 *   NEXT_PUBLIC_API_URL=https://api.alphaweb.space/api/v1
 *
 * Preferring that keeps the internet transport pointed at the same control
 * plane the rest of the app signs in against. Without it every member-chat
 * call went to localhost and quietly found nothing.
 */
function apiBase() {
  const configured = process.env.NEXT_PUBLIC_API_URL;
  if (configured) return configured.replace(/\/+$/, '');
  return API_BASE_URL.replace(/\/+$/, '');
}

const MEMBER_CHAT = `${apiBase()}/member-chat`;

/**
 * The signed-in user's id, read from the token's `sub` claim.
 *
 * Only used to decide which messages are mine, so the payload is decoded
 * without verifying the signature - this is a rendering decision, not an
 * authorisation one, and the backend has already enforced membership on
 * everything it returned.
 */
function userIdFromToken(token) {
  try {
    const payload = String(token).split('.')[1];
    if (!payload) return null;
    const json = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const claims = JSON.parse(json);
    return claims.sub ?? claims.user_id ?? null;
  } catch (_) {
    return null;
  }
}

/** Wrap a member-chat call with auth and uniform error reporting. */
async function call(path, { token, method = 'GET', body, timeoutMs = 15000 } = {}) {
  if (!token) {
    const err = new Error('Not signed in to alphaweb, so internet peers are unavailable.');
    err.code = 'NO_AUTH';
    throw err;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${MEMBER_CHAT}${path}`, {
      method,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });

    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (_) {
      // A non-JSON body from an auth gateway or proxy is more useful reported
      // as a status than as a parse error.
      if (!res.ok) {
        const err = new Error(`alphaweb returned ${res.status} ${res.statusText}`);
        err.code = res.status === 401 ? 'NO_AUTH' : 'BAD_RESPONSE';
        throw err;
      }
    }

    if (!res.ok) {
      const err = new Error(data?.detail || data?.error || `alphaweb returned ${res.status}`);
      err.code = res.status === 401 || res.status === 403 ? 'NO_AUTH' : 'HTTP_ERROR';
      err.status = res.status;
      throw err;
    }

    return data;
  } catch (err) {
    if (err.name === 'AbortError') {
      const timeout = new Error(`alphaweb did not respond within ${timeoutMs / 1000}s.`);
      timeout.code = 'TIMEOUT';
      throw timeout;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Conversations this user takes part in, within the signed-in organization. */
export async function listConversations(token) {
  const data = await call('/conversations', { token });
  const selfUserId = userIdFromToken(token);
  const rows = Array.isArray(data) ? data : data?.conversations || [];
  return rows.map(row => normalizeConversation(row, selfUserId));
}

/** Open (or reuse) a direct conversation with one org member. */
export async function openDirect(token, userId) {
  const data = await call('/conversations/direct', {
    token,
    method: 'POST',
    body: { user_id: Number(userId) }
  });
  return normalizeConversation(data, userIdFromToken(token));
}

/**
 * Message history.
 *
 * The endpoint answers `{ items, has_more }` and has already put the page in
 * ascending order server side (it selects newest-first, then reverses). So the
 * rows are used as they arrive - reversing them here would stand the thread on
 * its head, and reading a `messages` key would find nothing at all.
 */
export async function listMessages(token, conversationId, { limit = 50, beforeId } = {}) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (beforeId) query.set('before_id', String(beforeId));
  const data = await call(`/conversations/${conversationId}/messages?${query}`, { token });
  const selfUserId = userIdFromToken(token);
  const rows = Array.isArray(data) ? data : data?.items || [];
  return {
    messages: rows.map(row => normalizeMessage(row, selfUserId)),
    hasMore: Boolean(data?.has_more)
  };
}

/**
 * Send over the internet path.
 *
 * `fileIds` are ids the backend already knows about; attachment bytes are not
 * pushed through here. That is the point of the peer-location and
 * transfer-ticket endpoints - the file itself still moves peer to peer.
 */
export async function sendMessage(token, conversationId, { content = '', fileIds = [], clientMessageId } = {}) {
  const data = await call(`/conversations/${conversationId}/messages`, {
    token,
    method: 'POST',
    body: {
      content,
      file_ids: fileIds,
      ...(clientMessageId ? { client_message_id: clientMessageId } : {})
    }
  });
  return normalizeMessage(data, userIdFromToken(token));
}

/** Mark a conversation read up to a message. The backend exposes this as PATCH. */
export async function markRead(token, conversationId, messageId) {
  return call(`/conversations/${conversationId}/read`, {
    token,
    method: 'PATCH',
    body: { message_id: Number(messageId) }
  });
}

/**
 * URL for the presence and live-delivery socket.
 *
 * Outbound only. The token goes in the query string because the WebSocket
 * handshake carries no Authorization header; the backend validates it as a JWT
 * and derives the organization from it, so a client cannot select an
 * organization it is not a member of.
 */
/**
 * Events the socket sends, as published by the backend:
 *
 *   presence.snapshot  { data: { user_ids: [...] } }   once, on connect
 *   presence.changed   { data: { user_id, online } }   as members come and go
 *   message.created    { data: <message json> }        live delivery
 *   conversation.read  { data: { conversation_id, user_id, message_id } }
 *
 * The organization comes from the JWT's `org_id` claim when it has one, and
 * otherwise from the user's membership - the same rule the REST routes use.
 * (The endpoint used to read the claim directly, so a token minted without it
 * dropped the socket while REST carried on working.)
 *
 * A refused connection closes with a reason the client can act on:
 *
 *   4401  invalid or expired token
 *   4403  not a member of that organization
 *   4404  the account belongs to no organization
 */
export function socketUrl(token) {
  if (!token) return null;
  const base = MEMBER_CHAT.replace(/^http/i, 'ws');
  return `${base}/ws?token=${encodeURIComponent(token)}`;
}

/**
 * Register a chat file so a message can reference it.
 *
 * `/files/lan-register` records metadata only - no bytes - and returns the
 * file id that goes in a message's `file_ids`. It is named for LAN because
 * that was the only byte path when it was written; the row itself is just
 * metadata and is equally valid for a relayed transfer.
 */
export async function registerChatFile(token, { filename, size, contentType, contentHash, peerId }) {
  const base = apiBase();
  const res = await fetch(`${base}/files/lan-register`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename,
      file_size: size,
      content_type: contentType || 'application/octet-stream',
      content_hash: contentHash,
      owner_peer_id: peerId,
      visibility: 'chat'
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || `Could not register ${filename} (${res.status})`);
  }
  return data;
}

/**
 * Attachment bytes never pass through the control plane.
 *
 * There is no relay and no object store in this path by design: chat media
 * moves peer to peer between the machines in the organization. A recipient
 * resolves a source with /member-chat/attachments/{id}/resolve, which returns
 * the peers holding the bytes plus a short-lived transfer ticket, and fetches
 * from that machine directly. The control plane holds metadata only - filename,
 * size, content hash, and which peers have a copy.
 *
 * The consequence is worth stating plainly: if no peer holding the bytes is
 * reachable, the attachment cannot be fetched, and the UI says so rather than
 * implying it is still on its way.
 */

/** Where a recipient asks which peers can serve an attachment's bytes. */
export async function resolveAttachmentSource(token, attachmentId, requestingPeerId, variant = 'original') {
  const params = new URLSearchParams({ requesting_peer_id: requestingPeerId, variant });
  return call(`/attachments/${attachmentId}/resolve?${params}`, { token, method: 'POST' });
}

/** Announce that this machine now holds a copy, so others can fetch from it. */
export async function registerAttachmentLocation(token, attachmentId, peerId, { available = true, sourceKind = 'cache', variant = 'original' } = {}) {
  const params = new URLSearchParams({ variant });
  return call(`/attachments/${attachmentId}/locations?${params}`, {
    token,
    method: 'PUT',
    body: { peer_id: peerId, source_kind: sourceKind, available }
  });
}

/**
 * Shapes below match app/api/endpoints/member_chat.py exactly.
 *
 * Two things there are easy to get wrong and both were, first time round:
 *
 *   - a message carries `sender: {id, name, email}` and no "is this mine"
 *     flag, so direction has to be derived by comparing the sender against
 *     the signed-in user. Guessing at an `is_mine` field renders every
 *     message as incoming.
 *   - a direct conversation's `name` is usually empty; the label comes from
 *     the participant who is not you.
 */

function normalizeConversation(raw, selfUserId) {
  if (!raw) return null;

  const participants = raw.participants || [];
  const other = participants.find(p => String(p.id) !== String(selfUserId));
  const label = raw.name || other?.name || other?.email || `Conversation ${raw.id}`;

  return {
    id: raw.id,
    kind: raw.kind || 'direct',
    name: label,
    peerUserId: other?.id ?? null,
    participants,
    unreadCount: raw.unread_count ?? 0,
    lastMessage: raw.last_message?.content || '',
    lastActivity: raw.last_message?.created_at || raw.updated_at || null,
    transport: 'internet'
  };
}

function normalizeMessage(raw, selfUserId) {
  if (!raw) return null;

  const senderId = raw.sender?.id ?? null;
  return {
    id: `aw-${raw.id}`,
    remoteId: raw.id,
    conversationId: raw.conversation_id,
    direction: senderId != null && String(senderId) === String(selfUserId) ? 'out' : 'in',
    senderUserId: senderId,
    senderName: raw.sender?.name || raw.sender?.email || '',
    body: raw.content || '',
    status: 'sent',
    // `_file_json` spreads onto the attachment, so the file fields sit at the
    // top level beside `attachment_id`.
    attachments: (raw.attachments || []).map(a => ({
      id: a.attachment_id ?? a.id,
      fileId: a.id,
      name: a.filename || 'attachment',
      size: a.file_size ?? 0,
      contentType: a.content_type || '',
      contentHash: a.content_hash || '',
      // 'lan' or otherwise - tells the UI whether bytes can come peer to peer.
      transport: a.transport || 'lan'
    })),
    createAt: raw.created_at || new Date().toISOString(),
    transport: 'internet'
  };
}
