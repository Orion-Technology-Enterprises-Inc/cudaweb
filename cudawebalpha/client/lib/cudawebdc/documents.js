/**
 * Documents attached to a cudawebDC chat.
 *
 * Text is extracted once, on upload, and kept on disk rather than in memory: a
 * 300-page PDF is tens of megabytes of text, and holding several of them in
 * the Node heap for the life of the process is how the app ends up being
 * killed for memory.
 *
 * This lives in lib/ rather than in the route because a Next route module may
 * only export HTTP handlers - any extra export fails the build.
 */

import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import crypto from 'crypto';

const STORE = path.join(os.tmpdir(), 'cudaweb-dc-documents');

/** Ids are the ones this module minted, so a caller cannot walk out of STORE. */
const ID_RE = /^[0-9a-f-]{36}$/i;

/** Extract plain text. PDF and DOCX get real parsers; the rest is read as UTF-8. */
export async function extractText(name, buffer) {
  const ext = path.extname(name).toLowerCase();

  if (ext === '.pdf') {
    // pdf2md is already a dependency (the dataset pipeline uses it), so no new
    // module enters the installer for this.
    const mod = await import('@opendocsg/pdf2md');
    const pdf2md = mod.default || mod;
    return await pdf2md(new Uint8Array(buffer));
  }

  if (ext === '.docx') {
    const mod = await import('mammoth');
    const mammoth = mod.default || mod;
    const { value } = await mammoth.extractRawText({ buffer });
    return value;
  }

  return buffer.toString('utf8');
}

export async function storeDocument(name, buffer) {
  const text = String(await extractText(name, buffer)).trim();
  if (!text) {
    throw new Error(
      `${name} contained no extractable text (a scanned PDF needs OCR first).`
    );
  }

  const id = crypto.randomUUID();
  await fs.mkdir(STORE, { recursive: true });
  await fs.writeFile(path.join(STORE, `${id}.txt`), text, 'utf8');
  await fs.writeFile(
    path.join(STORE, `${id}.json`),
    JSON.stringify({ id, name, chars: text.length, uploadedAt: Date.now() }),
    'utf8'
  );
  return { id, name, chars: text.length };
}

export async function readDocuments(ids = []) {
  const out = [];
  for (const id of ids) {
    if (!ID_RE.test(id)) continue;
    try {
      const [text, meta] = await Promise.all([
        fs.readFile(path.join(STORE, `${id}.txt`), 'utf8'),
        fs.readFile(path.join(STORE, `${id}.json`), 'utf8').catch(() => '{}')
      ]);
      out.push({ id, text, ...JSON.parse(meta) });
    } catch (_) {
      /* dropped between upload and use */
    }
  }
  return out;
}

export async function deleteDocument(id) {
  if (!ID_RE.test(id)) throw new Error('invalid id');
  await Promise.all([
    fs.rm(path.join(STORE, `${id}.txt`), { force: true }),
    fs.rm(path.join(STORE, `${id}.json`), { force: true })
  ]);
}

/**
 * Fold the documents into a system message.
 *
 * Truncated per document rather than globally so that attaching a long file
 * cannot silently push a short one out of the prompt entirely. The budget is
 * characters, not tokens, because the tokenizer lives in the Python worker -
 * roughly 3.5 characters per token, kept deliberately conservative.
 */
export function buildDocumentContext(docs, charBudget = 24000) {
  if (!docs.length) return null;
  const perDoc = Math.max(1000, Math.floor(charBudget / docs.length));
  const parts = docs.map((d) => {
    const body = d.text.length > perDoc ? `${d.text.slice(0, perDoc)}\n…[truncated]` : d.text;
    return `### ${d.name}\n${body}`;
  });
  return (
    'The user attached the following documents. Answer from them where they ' +
    'are relevant, and say so when they do not cover the question.\n\n' +
    parts.join('\n\n')
  );
}
