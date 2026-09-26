import { API_BASE_URL } from '@/lib/config';
import { NextResponse } from 'next/server';
import { putBytes, localPeerId } from '@/lib/files/localStore';

/**
 * Add a document to the organization.
 *
 * The bytes never leave this machine. They are written to the local document
 * store and this route registers metadata only - filename, size, content type,
 * SHA-256 and the peer id holding them - with the control plane. Other members
 * fetch the bytes from here directly.
 *
 * This used to stream the file to S3 and return a bucket key. It no longer
 * does: organization documents follow the same peer-to-peer rule as chat
 * attachments, and there is no object store anywhere in the path.
 */

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Kept in step with MAX_FILE_SIZE in the backend so the limit is refused here,
// before the bytes are written, rather than after a round trip.
const MAX_FILE_SIZE = 100 * 1024 * 1024;

export async function POST(request) {
  try {
    const token =
      request.headers.get('authorization')?.replace('Bearer ', '') ||
      request.cookies?.get('auth_token')?.value;

    if (!token) {
      return NextResponse.json({ message: 'Authentication required' }, { status: 401 });
    }

    const formData = await request.formData();
    const file = formData.get('file');

    if (!file || typeof file.arrayBuffer !== 'function') {
      return NextResponse.json({ message: 'No file provided' }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());

    if (buffer.length === 0) {
      return NextResponse.json({ message: 'File is empty' }, { status: 400 });
    }
    if (buffer.length > MAX_FILE_SIZE) {
      return NextResponse.json(
        { message: `File exceeds the maximum size of ${MAX_FILE_SIZE / (1024 * 1024)}MB` },
        { status: 413 }
      );
    }

    // Store first, register second. If registration fails the bytes are still
    // here and the caller can retry; the reverse order would advertise a file
    // this machine does not actually hold.
    const { contentHash, size } = await putBytes(buffer);
    const peerId = localPeerId();

    const response = await fetch(`${API_BASE_URL}/files/lan-register`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        filename: file.name || 'unnamed',
        file_size: size,
        content_type: file.type || 'application/octet-stream',
        content_hash: contentHash,
        owner_peer_id: peerId,
        visibility: 'organization'
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      return NextResponse.json(
        { message: data.detail || 'Could not register the document' },
        { status: response.status }
      );
    }

    return NextResponse.json({ ...data, content_hash: contentHash, owner_peer_id: peerId });
  } catch (error) {
    console.error('Document add failed:', error);
    return NextResponse.json({ message: 'Internal server error' }, { status: 500 });
  }
}
