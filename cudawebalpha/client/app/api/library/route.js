import { NextResponse } from 'next/server';

/**
 * Files this app received or produced, kept so they can be found again.
 *
 * Three sources, and they are the reason this exists: an attachment someone
 * sent in Messages, a file downloaded from a LinkdOut feed, and a saved chat.
 * All three used to end up somewhere the app could not show - inside a
 * content-addressed store keyed by SHA-256, or in the browser's downloads
 * folder - so File Management had nothing real to list and was showing
 * invented folders instead.
 */

import {
  SOURCES,
  listLibrary,
  readFromLibrary,
  removeFromLibrary,
  saveToLibrary
} from '@/lib/files/library';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function badSource(source) {
  return NextResponse.json(
    { error: `source must be one of: ${SOURCES.join(', ')} (got ${source || 'nothing'})` },
    { status: 400 }
  );
}

/** List everything, or stream one file when source+name are given. */
export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const source = params.get('source');
  const name = params.get('name');

  if (!source && !name) {
    try {
      return NextResponse.json({ files: await listLibrary(), sources: SOURCES });
    } catch (err) {
      return NextResponse.json({ error: err.message }, { status: 500 });
    }
  }

  if (!SOURCES.includes(source)) return badSource(source);
  if (!name) return NextResponse.json({ error: 'a name is required' }, { status: 400 });

  try {
    const bytes = await readFromLibrary(source, name);
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(bytes.length),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Cache-Control': 'no-store'
      }
    });
  } catch (err) {
    return NextResponse.json({ error: `Not in the library: ${err.message}` }, { status: 404 });
  }
}

/**
 * Put something in.
 *
 * Multipart for real files, JSON for text the app generated - a saved chat is
 * a string this app just built, and making the page wrap it in a FormData to
 * hand back to the same process would be ceremony for its own sake.
 */
export async function POST(request) {
  const type = request.headers.get('content-type') || '';

  try {
    if (type.includes('application/json')) {
      const body = await request.json().catch(() => ({}));
      const source = body.source;
      if (!SOURCES.includes(source)) return badSource(source);
      if (typeof body.text !== 'string' || !body.text) {
        return NextResponse.json({ error: 'text is required' }, { status: 400 });
      }
      const saved = await saveToLibrary(source, body.name || 'saved.txt', Buffer.from(body.text, 'utf8'));
      return NextResponse.json(saved, { status: 201 });
    }

    const form = await request.formData();
    const source = form.get('source');
    if (!SOURCES.includes(source)) return badSource(source);

    const file = form.get('file');
    if (!file || typeof file.arrayBuffer !== 'function') {
      return NextResponse.json({ error: 'No file in the request' }, { status: 400 });
    }
    const saved = await saveToLibrary(
      source,
      form.get('name') || file.name || 'file',
      Buffer.from(await file.arrayBuffer())
    );
    return NextResponse.json(saved, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function DELETE(request) {
  const params = new URL(request.url).searchParams;
  const source = params.get('source');
  const name = params.get('name');
  if (!SOURCES.includes(source)) return badSource(source);
  if (!name) return NextResponse.json({ error: 'a name is required' }, { status: 400 });

  try {
    await removeFromLibrary(source, name);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
