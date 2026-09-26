import { NextResponse } from 'next/server';
import { API_BASE_URL } from '@/lib/config';
import { getBytes, putBytes, hashBytes, localPeerId } from '@/lib/files/localStore';
import { listPeers, coordinatorUrl } from '@/lib/messaging/peers';
import { logDiagnostic } from '@/lib/diagnostics';

/**
 * Fetch an organization document.
 *
 * Order of attempts:
 *   1. This machine's own store - the common case for anything added here, and
 *      for anything fetched before.
 *   2. The peer the control plane records as holding it.
 *
 * There is no third step. Without a reachable peer the bytes do not exist
 * anywhere this machine can see, and that is reported as such rather than as a
 * transient failure, because retrying will not help until the owner is online.
 *
 * Bytes that arrive are verified against the content hash before being handed
 * back, then cached locally - which also makes this machine a second source,
 * so a document survives its original owner going offline once someone else
 * has opened it.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const fileId = searchParams.get('fileId');
  const token =
    request.headers.get('authorization')?.replace('Bearer ', '') ||
    request.cookies?.get('auth_token')?.value;

  if (!fileId) {
    return NextResponse.json({ error: 'fileId is required' }, { status: 400 });
  }
  if (!token) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }

  // Metadata, including the content hash and which peer owns the bytes.
  let meta;
  try {
    const res = await fetch(`${API_BASE_URL}/files/${fileId}/peer`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    meta = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json(
        { error: meta.detail || `Could not look up that document (${res.status})` },
        { status: res.status }
      );
    }
  } catch (err) {
    return NextResponse.json(
      { error: `Could not reach the control plane: ${err.message}` },
      { status: 502 }
    );
  }

  const contentHash = String(meta.content_hash || '').toLowerCase();
  const filename = meta.filename || 'document';
  const contentType = meta.content_type || 'application/octet-stream';

  if (!/^[a-f0-9]{64}$/.test(contentHash)) {
    return NextResponse.json(
      { error: 'That document has no content hash recorded, so it cannot be verified or located.' },
      { status: 409 }
    );
  }

  // 1. Already here?
  const local = await getBytes(contentHash);
  if (local) {
    return fileResponse(local, filename, contentType);
  }

  // 2. Ask the peer that holds it.
  const ownerPeerId = meta.owner_peer_id || '';
  const { peers, error: peerError } = await listPeers();

  if (!peers.length) {
    // Distinguish "nobody is online" from "this machine cannot see the network
    // at all". They look identical to a user and have completely different
    // fixes - the second one was the actual cause of every failed fetch before
    // coordinator discovery existed, and reporting it as the first sent people
    // looking at the wrong machine.
    const blind = Boolean(peerError);
    logDiagnostic('files.fetch', blind ? 'node network not visible' : 'no peer holds the document', {
      filename,
      contentHash,
      ownerPeerId,
      coordinator: coordinatorUrl(),
      peerError
    });
    return NextResponse.json(
      {
        error: blind
          ? `This machine cannot see the organization's node network, so ${filename} cannot be ` +
            `fetched. ${peerError}`
          : `No machine holding ${filename} is online right now. Documents stay on the machine ` +
            'that added them, so its owner needs to be running cudaweb.',
        coordinator: coordinatorUrl(),
        reason: blind ? 'no-coordinator' : 'owner-offline'
      },
      { status: 503 }
    );
  }

  // Prefer the recorded owner; fall back to trying every connected peer, since
  // anyone who has opened the document before now holds a copy too.
  const ordered = [
    ...peers.filter(p => p.nodeId === ownerPeerId || p.name === ownerPeerId),
    ...peers.filter(p => p.nodeId !== ownerPeerId && p.name !== ownerPeerId)
  ].filter(p => p.address);

  const tried = [];
  for (const peer of ordered) {
    const base = peer.address.startsWith('http') ? peer.address : `http://${peer.address}`;
    try {
      // The token travels with the request: the serving machine verifies with
      // the control plane that this caller is entitled to the file, rather
      // than trusting that whoever reached the port must belong here.
      const res = await fetch(
        `${base}/api/files/peer?contentHash=${contentHash}&fileId=${encodeURIComponent(fileId)}` +
          `&filename=${encodeURIComponent(filename)}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(20000)
        }
      );
      if (!res.ok) {
        tried.push(`${peer.name}: HTTP ${res.status}`);
        continue;
      }

      const bytes = Buffer.from(await res.arrayBuffer());

      // Verify before trusting. A peer that returns the wrong bytes - corrupt,
      // truncated, or substituted - is caught here rather than handed to the
      // user as the document they asked for.
      if (hashBytes(bytes) !== contentHash) {
        tried.push(`${peer.name}: content did not match its hash`);
        continue;
      }

      await putBytes(bytes);
      await registerCopy(token, fileId).catch(() => {});
      return fileResponse(bytes, filename, contentType);
    } catch (err) {
      tried.push(`${peer.name}: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`);
    }
  }

  logDiagnostic('files.fetch', 'every peer holding the document failed', {
    filename,
    contentHash,
    attempts: tried
  });
  return NextResponse.json(
    {
      error:
        `No machine holding ${filename} could be reached. Documents live on the machine ` +
        'that added them, so the owner needs to be online and on the same network or overlay.',
      attempts: tried
    },
    { status: 503 }
  );
}

/** Tell the control plane this machine now has a copy, so it becomes a source
 *  for everyone else. */
async function registerCopy(token, fileId) {
  await fetch(`${API_BASE_URL}/files/${fileId}/locations`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ peer_id: localPeerId(), source_kind: 'cache', available: true })
  });
}

function fileResponse(bytes, filename, contentType) {
  return new NextResponse(bytes, {
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(bytes.length),
      'Content-Disposition': `attachment; filename="${String(filename).replace(/"/g, '')}"`
    }
  });
}
