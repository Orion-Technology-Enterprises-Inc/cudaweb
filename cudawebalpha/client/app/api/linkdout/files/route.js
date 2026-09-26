import { NextResponse } from 'next/server';

/**
 * Files shared in a LinkdOut feed.
 *
 * Separate from the JSON proxy next door because this door carries BYTES.
 * That proxy parses every request as JSON and re-serialises every response as
 * JSON, which is exactly right for rosters and posts and exactly wrong for a
 * 40 MB video: it would base64 it through two parsers on the way in and rebuild
 * it in memory on the way out.
 *
 * The browser sends multipart, because that is what a file input produces. The
 * service is sent the raw body with the name in a header, because it is a
 * standard-library HTTP server with no multipart parser and no business
 * growing one. This route is the only place those two facts meet.
 */

import { LINKDOUT_API, tokenFrom } from '@/lib/linkdout/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Matches the service's own cap, so a too-large file is refused here rather
 *  than after being pushed across a loopback socket. */
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

/**
 * Where the LinkdOut holding this server is.
 *
 * A file posted to a server is on the machine that server lives on. For a
 * remote one the hop goes to THAT machine's app - its service binds loopback
 * there just as it does here, and the app on 1717 is the door that is open.
 * `host` comes from an invite the person pasted and is validated, not trusted.
 */
function remoteHost(request) {
  const host = new URL(request.url).searchParams.get('host');
  if (!host || !/^[A-Za-z0-9.\-]{1,253}:\d{2,5}$/.test(String(host))) return null;
  return `http://${host}/api/linkdout/files`;
}

function unauthorized() {
  return NextResponse.json({ error: 'Sign in to use LinkdOut' }, { status: 401 });
}

function badServer() {
  return NextResponse.json({ error: 'A serverId is required' }, { status: 400 });
}

/** Header values may only carry latin-1; filenames routinely are not. */
function encodeName(name) {
  return encodeURIComponent(String(name || 'upload'));
}

async function failure(res) {
  const data = await res.json().catch(() => ({}));
  return NextResponse.json(
    { error: data.detail || data.error || `LinkdOut request failed (${res.status})` },
    { status: res.status }
  );
}

/** Stage a file against a server, ready to be attached to a post. */
export async function POST(request) {
  const token = tokenFrom(request);
  if (!token) return unauthorized();

  const serverId = new URL(request.url).searchParams.get('serverId');
  if (!/^\d+$/.test(serverId || '')) return badServer();

  let form;
  try {
    form = await request.formData();
  } catch (err) {
    return NextResponse.json({ error: `Malformed upload: ${err.message}` }, { status: 400 });
  }

  const file = form.get('file');
  if (!file || typeof file.arrayBuffer !== 'function') {
    return NextResponse.json({ error: 'No file in the request' }, { status: 400 });
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: `That file is larger than the ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB limit` },
      { status: 413 }
    );
  }

  const body = Buffer.from(await file.arrayBuffer());
  const remote = remoteHost(request);

  try {
    // To another machine, send what a browser would have sent: its route is
    // this same route, and it does the raw-body hop against its own service.
    if (remote) {
      const onward = new FormData();
      onward.append(
        'file',
        new Blob([body], { type: file.type || 'application/octet-stream' }),
        file.name || 'upload'
      );
      const res = await fetch(`${remote}?serverId=${serverId}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: onward,
        signal: AbortSignal.timeout(600000)
      });
      if (!res.ok) return await failure(res);
      return NextResponse.json(await res.json());
    }

    const res = await fetch(`${LINKDOUT_API}/linkdout/servers/${serverId}/files`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(body.length),
        'X-File-Name': encodeName(file.name),
        'X-File-Type': file.type || 'application/octet-stream'
      },
      body,
      signal: AbortSignal.timeout(600000)
    });
    if (!res.ok) return await failure(res);
    return NextResponse.json(await res.json());
  } catch (err) {
    return NextResponse.json(
      { error: `Could not reach the LinkdOut service (${err.message})` },
      { status: 502 }
    );
  }
}

/** Download one. Streamed rather than buffered - the file may be large, and
 *  nothing here needs to look at it. */
export async function GET(request) {
  const token = tokenFrom(request);
  if (!token) return unauthorized();

  const params = new URL(request.url).searchParams;
  const serverId = params.get('serverId');
  const id = params.get('id');
  if (!/^\d+$/.test(serverId || '')) return badServer();
  if (!/^\d+$/.test(id || '')) {
    return NextResponse.json({ error: 'A file id is required' }, { status: 400 });
  }

  const remote = remoteHost(request);

  try {
    const res = await fetch(
      remote
        ? `${remote}?serverId=${serverId}&id=${id}`
        : `${LINKDOUT_API}/linkdout/servers/${serverId}/files/${id}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(600000)
      }
    );
    if (!res.ok) return await failure(res);

    const headers = new Headers();
    for (const name of ['content-type', 'content-length', 'content-disposition']) {
      const value = res.headers.get(name);
      if (value) headers.set(name, value);
    }
    headers.set('Cache-Control', 'no-store');
    return new NextResponse(res.body, { status: 200, headers });
  } catch (err) {
    return NextResponse.json(
      { error: `Could not reach the LinkdOut service (${err.message})` },
      { status: 502 }
    );
  }
}

/** Discard one: your own file before it is posted, or any of them if you
 *  administer the server. The service decides which - not this route. */
export async function DELETE(request) {
  const token = tokenFrom(request);
  if (!token) return unauthorized();

  const params = new URL(request.url).searchParams;
  const serverId = params.get('serverId');
  const id = params.get('id');
  if (!/^\d+$/.test(serverId || '') || !/^\d+$/.test(id || '')) {
    return NextResponse.json({ error: 'A serverId and file id are required' }, { status: 400 });
  }

  const remote = remoteHost(request);

  try {
    const res = await fetch(
      remote
        ? `${remote}?serverId=${serverId}&id=${id}`
        : `${LINKDOUT_API}/linkdout/servers/${serverId}/files/${id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30000)
      }
    );
    if (!res.ok) return await failure(res);
    return NextResponse.json(await res.json().catch(() => ({ ok: true })));
  } catch (err) {
    return NextResponse.json(
      { error: `Could not reach the LinkdOut service (${err.message})` },
      { status: 502 }
    );
  }
}
