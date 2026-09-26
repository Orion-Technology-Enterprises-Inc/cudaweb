import { NextResponse } from 'next/server';

import { deleteDocument, storeDocument } from '@/lib/cudawebdc/documents';

/**
 * Upload a document for the loaded model to read.
 *
 * Extraction and storage live in lib/cudawebdc/documents.js - a Next route
 * module may only export HTTP handlers.
 */

export const runtime = 'nodejs';

export async function POST(request) {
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

  const name = file.name || 'document';
  const buffer = Buffer.from(await file.arrayBuffer());

  try {
    return NextResponse.json(await storeDocument(name, buffer));
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 415 });
  }
}

export async function DELETE(request) {
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });
  try {
    await deleteDocument(id);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
