/**
 * Saving a conversation as a plain text file.
 *
 * Plain text on purpose. A transcript is most useful when it can be read,
 * searched and pasted anywhere without this app - opened in Notepad, attached
 * to a ticket, kept for a record. JSON would preserve more structure and be
 * worse at every one of those.
 *
 * The same function serves three conversations that store their messages
 * differently - the cudawebDC model chat, LinkdOut feeds, and messages with
 * people - because each caller says how to read ONE of its entries and this
 * handles the rest. Three separate save buttons producing three different file
 * layouts would be the obvious alternative and a worse one.
 */

/** A timestamp that sorts, reads, and is legal in a filename. */
function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `_${pad(date.getHours())}${pad(date.getMinutes())}`
  );
}

/** Anything a filesystem would object to, replaced. */
function safeName(text) {
  return String(text || 'chat')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

function when(value) {
  if (!value) return '';
  // Seconds or milliseconds: LinkdOut stores Unix seconds, the message store
  // stores milliseconds, and a transcript dated 1970 helps nobody.
  const n = Number(value);
  const ms = Number.isFinite(n) ? (n > 1e12 ? n : n * 1000) : Date.parse(value);
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toLocaleString();
}

/**
 * Build the transcript text.
 *
 * `entries` are the raw messages; `format` turns one into
 * `{ who, text, at, note }`. Everything else - the header, the spacing, the
 * separator - is the same for every conversation, which is the point.
 */
export function buildTranscript({ title, subtitle = null, entries = [], format }) {
  const lines = [];
  lines.push(title);
  lines.push('='.repeat(title.length));
  if (subtitle) lines.push(subtitle);
  lines.push(`Saved ${new Date().toLocaleString()}`);
  lines.push(`${entries.length} message${entries.length === 1 ? '' : 's'}`);
  lines.push('');

  for (const entry of entries) {
    const { who, text, at, note } = format(entry) || {};
    const header = [who || 'unknown', when(at)].filter(Boolean).join('  ·  ');
    lines.push(header);
    lines.push('-'.repeat(Math.max(header.length, 8)));
    lines.push(String(text ?? '').trimEnd() || '(no text)');
    if (note) lines.push(`[${note}]`);
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Build it and hand it to the browser to save.
 *
 * Through a blob rather than a data: URL - a long conversation exceeds what
 * some browsers accept in a URL, and silently saving a truncated transcript is
 * worse than not offering the button.
 */
export function saveTranscript({ title, subtitle = null, entries = [], format, filename = null }) {
  const text = buildTranscript({ title, subtitle, entries, format });
  const name = filename || `${safeName(title)} ${stamp()}.txt`;

  // Also filed where the app can find it again. The browser download goes
  // wherever that browser sends downloads, which is outside this app entirely -
  // so a saved chat would otherwise be invisible in File Management, which is
  // the one place somebody would look for it.
  fetch('/api/library', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: 'chats', name, text })
  }).catch(() => {
    /* the download below is the copy that matters; filing is a convenience */
  });

  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
  return { name, characters: text.length };
}
