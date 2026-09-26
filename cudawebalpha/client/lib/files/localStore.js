/**
 * Local document store.
 *
 * Organization documents live on the machine that added them, exactly as chat
 * attachments do. The control plane records metadata - filename, size, content
 * type, SHA-256, and which peer holds the bytes - and nothing else. There is no
 * object store and no server-side copy.
 *
 * The consequence, stated plainly because it is a real constraint and not a
 * bug: a document whose owner is offline cannot be fetched. Callers surface
 * that rather than implying the file is still arriving.
 *
 * Files are addressed by content hash, so two people adding the same document
 * store one copy each locally but agree on its identity, and a transfer can be
 * verified end to end.
 */

import fs from 'fs/promises';
import { createHash } from 'crypto';
import os from 'os';
import path from 'path';

/**
 * Where bytes live on this machine.
 *
 * CUDAWEB_DOCUMENT_DIR is set by the Electron main process to the app's
 * userData directory. The fallback keeps `next dev` working outside Electron,
 * where that variable does not exist.
 */
export function documentDir() {
  return (
    process.env.CUDAWEB_DOCUMENT_DIR ||
    path.join(os.homedir(), '.cudaweb', 'documents')
  );
}

/** Content-addressed path. Split by prefix so one directory never holds
 *  hundreds of thousands of entries, which some filesystems handle badly. */
function pathForHash(hash) {
  return path.join(documentDir(), hash.slice(0, 2), hash);
}

/** SHA-256 of a buffer, as lowercase hex. Matches what the backend stores and
 *  what the chat transfer path verifies against. */
export function hashBytes(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Write bytes into the local store.
 *
 * Returns { contentHash, size, alreadyPresent }. Writing is idempotent: the
 * same bytes produce the same path, so re-adding a document costs a stat rather
 * than a second copy.
 */
export async function putBytes(buffer) {
  const contentHash = hashBytes(buffer);
  const target = pathForHash(contentHash);

  try {
    const existing = await fs.stat(target);
    return { contentHash, size: existing.size, alreadyPresent: true };
  } catch {
    // Not stored yet - fall through and write it.
  }

  await fs.mkdir(path.dirname(target), { recursive: true });
  // Write to a temporary name and rename into place, so a crash mid-write
  // cannot leave a truncated file sitting at the address of valid content.
  const temp = `${target}.partial-${process.pid}`;
  await fs.writeFile(temp, buffer);
  await fs.rename(temp, target);

  return { contentHash, size: buffer.length, alreadyPresent: false };
}

/** Read bytes back, or null when this machine does not hold them. */
export async function getBytes(contentHash) {
  if (!/^[a-f0-9]{64}$/i.test(String(contentHash || ''))) return null;
  try {
    return await fs.readFile(pathForHash(String(contentHash).toLowerCase()));
  } catch {
    return null;
  }
}

/** Whether this machine holds these bytes. */
export async function hasBytes(contentHash) {
  if (!/^[a-f0-9]{64}$/i.test(String(contentHash || ''))) return false;
  try {
    await fs.stat(pathForHash(String(contentHash).toLowerCase()));
    return true;
  } catch {
    return false;
  }
}

/** Remove bytes this machine holds. Other peers may still have their own copy;
 *  this only gives up the local one. */
export async function removeBytes(contentHash) {
  if (!/^[a-f0-9]{64}$/i.test(String(contentHash || ''))) return false;
  try {
    await fs.unlink(pathForHash(String(contentHash).toLowerCase()));
    return true;
  } catch {
    return false;
  }
}

/** Stable id for this machine as a peer, shared with the chat transport so a
 *  machine is one peer everywhere rather than one per feature. */
export function localPeerId() {
  return process.env.CUDAWEB_PEER_ID || `peer-${os.hostname()}`;
}
