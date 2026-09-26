/**
 * The library: files this app received or produced, kept where a person can
 * find them again.
 *
 * WHY THIS IS NOT THE DOCUMENT STORE NEXT DOOR
 * --------------------------------------------
 * localStore.js is content-addressed - bytes live at a path derived from their
 * SHA-256, which is exactly right for peer transfer (idempotent, verifiable,
 * deduplicated) and useless for browsing. Nobody opens File Management looking
 * for `a3/a3f9c2...`. So a file that arrives in a message, or is downloaded
 * from a LinkdOut feed, or is a chat somebody saved, ALSO gets a copy here
 * under its own name, filed by where it came from.
 *
 * A copy rather than a move: the content store is what the transfer path
 * verifies against and what other peers fetch, and taking a file out of it to
 * make the UI tidier would break the thing that actually works.
 */

import fs from 'fs/promises';
import path from 'path';

import { documentDir } from './localStore';

/** The sources a file can come from. Anything else is refused. */
export const SOURCES = ['messages', 'linkdout', 'chats'];

export const SOURCE_LABELS = {
  messages: 'From Messages',
  linkdout: 'From LinkdOut',
  chats: 'Saved chats'
};

export function libraryDir(source = null) {
  const root = path.join(documentDir(), 'library');
  if (!source) return root;
  if (!SOURCES.includes(source)) throw new Error(`unknown source: ${source}`);
  return path.join(root, source);
}

/**
 * A filename that is a NAME and never a path.
 *
 * What arrives here came from a message, a feed post, or a chat title - none
 * of which this app controls. Separators and traversal go, and so does
 * anything Windows refuses in a filename.
 */
export function safeName(name) {
  const base = String(name || 'file')
    .replace(/\\/g, '/')
    .split('/')
    .pop();
  // No control characters and nothing Windows refuses in a name. Written as a
  // filter rather than a character class because the escapes for a control
  // range are easy to get wrong and impossible to see when they are.
  const cleaned = [...base]
    .filter((ch) => ch.charCodeAt(0) > 31 && !'<>:"|?*'.includes(ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 180);
  return cleaned || 'file';
}

/** Add a suffix rather than overwriting: two files may honestly share a name. */
async function freePath(source, name) {
  const dir = libraryDir(source);
  const parsed = path.parse(safeName(name));
  for (let i = 0; i < 500; i += 1) {
    const candidate = i === 0 ? `${parsed.name}${parsed.ext}` : `${parsed.name} (${i})${parsed.ext}`;
    const full = path.join(dir, candidate);
    try {
      await fs.access(full);
    } catch (_) {
      return { full, name: candidate };
    }
  }
  return {
    full: path.join(dir, `${parsed.name} ${Date.now()}${parsed.ext}`),
    name: `${parsed.name} ${Date.now()}${parsed.ext}`
  };
}

export async function saveToLibrary(source, name, buffer) {
  const dir = libraryDir(source);
  await fs.mkdir(dir, { recursive: true });
  const { full, name: finalName } = await freePath(source, name);
  await fs.writeFile(full, buffer);
  const stat = await fs.stat(full);
  return { source, name: finalName, size: stat.size, savedAt: stat.mtimeMs };
}

/** Everything in the library, newest first, grouped by nothing - the caller
 *  groups. Missing directories are simply empty, not an error. */
export async function listLibrary() {
  const out = [];
  for (const source of SOURCES) {
    let entries = [];
    try {
      entries = await fs.readdir(libraryDir(source), { withFileTypes: true });
    } catch (_) {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      try {
        const stat = await fs.stat(path.join(libraryDir(source), entry.name));
        out.push({ source, name: entry.name, size: stat.size, savedAt: stat.mtimeMs });
      } catch (_) {
        /* vanished between listing and stat */
      }
    }
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}

/** Resolve a file inside the library, refusing anything that escapes it. */
export function libraryPath(source, name) {
  const dir = libraryDir(source);
  const full = path.join(dir, safeName(name));
  const resolved = path.resolve(full);
  if (resolved !== path.resolve(dir, path.basename(resolved))) {
    throw new Error('that name does not belong to this library');
  }
  return resolved;
}

export async function readFromLibrary(source, name) {
  return fs.readFile(libraryPath(source, name));
}

export async function removeFromLibrary(source, name) {
  await fs.rm(libraryPath(source, name), { force: true });
}
