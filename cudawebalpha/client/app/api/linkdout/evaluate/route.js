import { NextResponse } from 'next/server';

/**
 * Have a LinkdOut server's own model read what you are about to post.
 *
 * WHY THE SERVER'S MODEL AND NOT SOME OTHER ONE
 * ---------------------------------------------
 * A LinkdOut server exists because several people pooled machines to run one
 * model together. Evaluating a document with anything else would quietly make
 * that pooling beside the point - the answer everyone sees has to come from the
 * thing everyone is contributing to. So this goes through /api/linkdout/v1,
 * which resolves the server, finds its coordinator, and hands the work to the
 * gateway already running on this machine.
 *
 * WHAT THIS ROUTE DOES NOT DO
 * ---------------------------
 * It does not post. It returns the evaluation to the page, which shows it and
 * lets the person decide whether to share it. A model's reading of a contract
 * going into a shared feed without its author seeing it first is not a feature.
 */

import { extractText } from '@/lib/cudawebdc/documents';
import { LINKDOUT_API, tokenFrom } from '@/lib/linkdout/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Per attachment, so one long file cannot crowd the others out entirely. */
const PER_FILE_CHARS = 12000;
const MAX_FILES = 8;

/** Extensions we can turn into text at all. Anything else is named in the
 *  prompt but not read - saying so is better than sending the model a blob. */
const READABLE = /\.(pdf|docx|txt|md|markdown|csv|tsv|json|ya?ml|log|html?|xml|py|js|jsx|ts|tsx|c|h|cpp|java|go|rs|rb|sh|sql|ini|toml|cfg)$/i;

async function fetchAttachment(token, serverId, id) {
  const res = await fetch(`${LINKDOUT_API}/linkdout/servers/${serverId}/files/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(120000)
  });
  if (!res.ok) return null;
  const disposition = res.headers.get('content-disposition') || '';
  const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const name = match ? decodeURIComponent(match[1]) : `file-${id}`;
  return { name, buffer: Buffer.from(await res.arrayBuffer()) };
}

/** The files, as text the model can actually read. */
async function readFiles(token, serverId, ids) {
  const parts = [];
  for (const id of ids.slice(0, MAX_FILES)) {
    const file = await fetchAttachment(token, serverId, id);
    if (!file) continue;

    if (!READABLE.test(file.name)) {
      parts.push(`### ${file.name}\n[${file.buffer.length} bytes - not a text or document format, so its contents are not included.]`);
      continue;
    }
    try {
      const text = String(await extractText(file.name, file.buffer)).trim();
      if (!text) {
        parts.push(`### ${file.name}\n[No extractable text - a scanned PDF would need OCR first.]`);
        continue;
      }
      const body = text.length > PER_FILE_CHARS ? `${text.slice(0, PER_FILE_CHARS)}\n…[truncated]` : text;
      parts.push(`### ${file.name}\n${body}`);
    } catch (err) {
      parts.push(`### ${file.name}\n[Could not be read: ${err.message}]`);
    }
  }
  return parts;
}

export async function POST(request) {
  const token = tokenFrom(request);
  if (!token) {
    return NextResponse.json({ error: 'Sign in to use LinkdOut' }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const serverId = Number(body.serverId);
  const model = String(body.model || '').trim();
  const text = String(body.text || '').trim();
  const ids = (Array.isArray(body.attachmentIds) ? body.attachmentIds : [])
    .map(Number)
    .filter(Number.isInteger);

  if (!Number.isInteger(serverId) || serverId <= 0) {
    return NextResponse.json({ error: 'A serverId is required' }, { status: 400 });
  }
  // Evaluating uses the server's model, and which model belongs to which
  // server is answered by the LinkdOut on the machine hosting it. Saying so
  // beats resolving nothing and reporting that no server is running a model.
  if (body.host) {
    return NextResponse.json(
      {
        error:
          'Evaluating uses this server\u2019s model, which is run from the machine hosting ' +
          'the server. Ask an admin there to evaluate, or create a server on this machine.'
      },
      { status: 409 }
    );
  }
  if (!model) {
    return NextResponse.json(
      {
        error:
          'This server has no model set, so there is nothing to evaluate with. ' +
          'Its admin sets one when creating it.'
      },
      { status: 409 }
    );
  }
  if (!text && !ids.length) {
    return NextResponse.json(
      { error: 'Write something or attach a file to evaluate' },
      { status: 400 }
    );
  }

  const documents = await readFiles(token, serverId, ids);

  const prompt = [
    text ? `The person wrote:\n\n${text}` : 'The person shared these files without a note.',
    documents.length ? `\n\nThey attached:\n\n${documents.join('\n\n')}` : ''
  ]
    .join('')
    .trim();

  const messages = [
    {
      role: 'system',
      content:
        'You are reading something a colleague is about to share with their team. ' +
        'Give a short, concrete evaluation: what it says, what stands out, and anything ' +
        'that looks wrong, risky, or missing. Say plainly when the material does not ' +
        'support an answer rather than filling the gap.'
    },
    { role: 'user', content: prompt }
  ];

  try {
    // Through this app's own OpenAI-compatible endpoint, so the work of
    // finding the server's coordinator is not duplicated here.
    const origin = new URL(request.url).origin;
    const upstream = await fetch(`${origin}/api/linkdout/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: `${serverId}:${model}`,
        messages,
        stream: false,
        max_tokens: 900
      }),
      signal: AbortSignal.timeout(900000)
    });

    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      return NextResponse.json(
        { error: data?.error?.message || data?.error || `Evaluation failed (${upstream.status})` },
        { status: upstream.status }
      );
    }

    const evaluation = String(data?.choices?.[0]?.message?.content || '').trim();
    if (!evaluation) {
      return NextResponse.json({ error: 'The model returned nothing' }, { status: 502 });
    }

    return NextResponse.json({
      evaluation,
      model,
      // What the model was actually shown, so the page can say how many files
      // made it in rather than implying all of them did.
      files_read: documents.length
    });
  } catch (err) {
    return NextResponse.json(
      { error: `Could not run the evaluation: ${err.message}` },
      { status: 502 }
    );
  }
}
