import { NextResponse } from 'next/server';
import { readDiagnostics, diagnosticsPath, environmentSummary, logDiagnostic } from '@/lib/diagnostics';

/**
 * The support log, as plain text.
 *
 * GET returns the file so it can be read on screen or saved and sent from a
 * machine nobody can log into. It leads with an environment summary, because
 * "which coordinator did it think it should use" answers most connection
 * questions before the log lines are even read.
 *
 * POST appends a line, so the browser side can record failures that never
 * reach a server route.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  const download = new URL(request.url).searchParams.get('download') === '1';
  const env = environmentSummary();

  const header = [
    'cudaweb diagnostics',
    `generated       ${new Date().toISOString()}`,
    `log file        ${diagnosticsPath()}`,
    `platform        ${env.platform}`,
    `hostname        ${env.hostname}`,
    `node            ${env.node}`,
    `coordinator     ${env.coordinator}`,
    `document store  ${env.documentDir}`,
    `peer port       ${env.peerPort}`,
    '',
    '--- recorded failures -------------------------------------------------',
    ''
  ].join('\n');

  const body = header + (readDiagnostics() || '(nothing recorded yet)\n');

  if (download) {
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="cudaweb-diagnostics.txt"'
      }
    });
  }

  return new NextResponse(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  logDiagnostic(String(body.where || 'ui'), String(body.message || ''), body.detail);
  return NextResponse.json({ ok: true });
}
