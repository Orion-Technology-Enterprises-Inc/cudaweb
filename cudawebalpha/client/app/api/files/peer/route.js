import { NextResponse } from 'next/server';
import { getBytes, hasBytes } from '@/lib/files/localStore';
import { API_BASE_URL } from '@/lib/config';
import { logDiagnostic } from '@/lib/diagnostics';

/**
 * Serve document bytes to another machine in the organization.
 *
 * This is the receiving half of the peer-to-peer document path, and the reason
 * there is no object store: the machine that added a file is the machine that
 * serves it. The app's own HTTP server is the listener, so nothing binds a
 * second port and nothing is relayed through the coordinator.
 *
 * Who is allowed to fetch: anyone whose alphaweb token proves they are a
 * member of the organization this document belongs to. The caller sends its
 * own token, and this machine asks the control plane whether that token can
 * see that file. Membership is the entitlement, and the control plane is the
 * authority on membership - so it is the one asked.
 *
 * This replaced an IP check against the coordinator's node list, which did not
 * work and was not safe. A direct peer connection carries no x-forwarded-for
 * header, so the caller address was empty, the comparison was skipped, and any
 * machine that could reach this port could fetch any document by hash. It read
 * as authorization while granting none.
 *
 * The cost is that serving a document needs the control plane reachable. Both
 * machines are signed in already, so in practice it is available - and failing
 * closed is the right direction for a check like this.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Does this caller's token grant access to this file?
 *
 * /files/{id}/peer is already scoped to the caller's organization and returns
 * 404 for anything they cannot see, so a 200 IS the authorization decision.
 * Its content hash is compared with the one requested, which stops a valid
 * member of one document's org using that access to pull unrelated bytes.
 */
async function callerMayFetch(token, fileId, contentHash) {
  if (!token || !fileId) return { ok: false, reason: 'missing token or fileId' };
  try {
    const res = await fetch(`${API_BASE_URL}/files/${encodeURIComponent(fileId)}/peer`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
      cache: 'no-store'
    });
    if (!res.ok) return { ok: false, reason: `control plane refused (${res.status})` };
    const meta = await res.json().catch(() => ({}));
    if (String(meta.content_hash || '').toLowerCase() !== contentHash) {
      return { ok: false, reason: 'requested hash does not match that file' };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: `could not verify with the control plane: ${err.message}` };
  }
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const contentHash = String(searchParams.get('contentHash') || '').toLowerCase();
  const filename = searchParams.get('filename') || 'document';

  if (!/^[a-f0-9]{64}$/.test(contentHash)) {
    return NextResponse.json({ error: 'A valid contentHash is required' }, { status: 400 });
  }

  const token =
    request.headers.get('authorization')?.replace('Bearer ', '') ||
    request.cookies?.get('auth_token')?.value;
  const fileId = searchParams.get('fileId');

  const allowed = await callerMayFetch(token, fileId, contentHash);
  if (!allowed.ok) {
    logDiagnostic('files.peer', 'refused a document request', {
      fileId,
      contentHash,
      reason: allowed.reason
    });
    return NextResponse.json(
      { error: `Not authorized to fetch this document: ${allowed.reason}` },
      { status: 403 }
    );
  }

  if (!(await hasBytes(contentHash))) {
    return NextResponse.json(
      { error: 'This machine does not hold those bytes' },
      { status: 404 }
    );
  }

  const bytes = await getBytes(contentHash);
  if (!bytes) {
    return NextResponse.json({ error: 'Could not read the document' }, { status: 500 });
  }

  return new NextResponse(bytes, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(bytes.length),
      'Content-Disposition': `attachment; filename="${String(filename).replace(/"/g, '')}"`,
      // The caller knows the digest it asked for; naming it back lets a client
      // verify the transfer without a second lookup.
      'X-Content-Hash': contentHash
    }
  });
}
