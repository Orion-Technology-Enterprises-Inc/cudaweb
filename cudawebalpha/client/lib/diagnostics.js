/**
 * A single plain-text file recording what went wrong, for machines you cannot
 * put a debugger on.
 *
 * There is already a daily app-*.log, but it captures everything and rotates by
 * date, so asking someone to "send the log" means explaining which file and
 * hoping the failure was today. This is one file, one path, append-only, and
 * scoped to failures - the thing to attach when a machine will not connect.
 *
 * Everything here is best-effort. Diagnostics must never be the reason a
 * request fails, so every write swallows its own errors.
 */

import fs from 'fs';
import path from 'path';
import os from 'os';

const MAX_BYTES = 2 * 1024 * 1024;

export function diagnosticsPath() {
  const base =
    process.env.CUDAWEB_USER_DATA ||
    process.env.CUDAWEB_DOCUMENT_DIR ||
    path.join(os.homedir(), '.cudaweb');
  return path.join(base, 'logs', 'cudaweb-diagnostics.txt');
}

function rotateIfLarge(file) {
  try {
    const stat = fs.statSync(file);
    if (stat.size > MAX_BYTES) {
      // Keep exactly one previous file. More history is rarely what anyone
      // wants from a support log, and unbounded growth on a user's machine is
      // its own bug.
      fs.renameSync(file, `${file}.1`);
    }
  } catch {
    // No file yet, or not statable - nothing to rotate.
  }
}

/**
 * Record a failure.
 *
 * `where` is the subsystem ("files.fetch", "cudawebdc.join") so a reader can
 * tell at a glance which pathway broke, which is the first question when a
 * machine will not join or a document will not transfer.
 */
export function logDiagnostic(where, message, detail) {
  try {
    const file = diagnosticsPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    rotateIfLarge(file);

    const stamp = new Date().toISOString();
    let line = `[${stamp}] ${where}: ${message}`;
    if (detail !== undefined && detail !== null) {
      let rendered;
      try {
        rendered = typeof detail === 'string' ? detail : JSON.stringify(detail);
      } catch {
        rendered = String(detail);
      }
      // Long payloads bury the useful line; the head of it is what matters.
      if (rendered.length > 1200) rendered = `${rendered.slice(0, 1200)}...[truncated]`;
      line += ` | ${rendered}`;
    }
    fs.appendFileSync(file, `${line}${os.EOL}`, 'utf8');
  } catch {
    // Never let logging break the caller.
  }
}

/** One-line context header, useful at the top of a support report. */
export function environmentSummary() {
  return {
    platform: `${os.platform()} ${os.release()} ${os.arch()}`,
    hostname: os.hostname(),
    node: process.version,
    coordinator:
      process.env.CUDAWEBDC_DISCOVERED_URL ||
      process.env.CUDAWEBDC_COORDINATOR_URL ||
      '(none discovered)',
    documentDir: process.env.CUDAWEB_DOCUMENT_DIR || '(default)',
    peerPort: process.env.CUDAWEB_PEER_PORT || '31340'
  };
}

/** Read the log back for display or download. */
export function readDiagnostics(maxBytes = 512 * 1024) {
  try {
    const file = diagnosticsPath();
    const stat = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    try {
      const start = Math.max(0, stat.size - maxBytes);
      const length = stat.size - start;
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, start);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}
