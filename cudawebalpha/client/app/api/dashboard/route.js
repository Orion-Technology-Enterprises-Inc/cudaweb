import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import os from 'os';

/**
 * Real dashboard data for the current organization.
 *
 * Replaces app/projects/[projectId]/dashboard/data/mockData.js, which reported
 * a fixed "137 nodes connected, 1245 active users, 99% health" on every
 * machine. Invented figures on a dashboard are worse than no dashboard: they
 * look authoritative and are impossible to distinguish from real ones.
 *
 * Everything below is either measured locally or fetched from the control
 * plane. Anything we cannot determine is returned as null, and the UI shows a
 * dash rather than a number.
 */

/** Control-plane org info, when the user is signed in. */
async function fetchOrg(request) {
  const apiBase = process.env.NEXT_PUBLIC_API_URL;
  if (!apiBase) return null;

  // The renderer holds the token; it forwards it on this call.
  // Endpoint is GET /org (current org from the JWT), not /org/me. It is
  // singular, and it sits under the /api/v1 prefix that NEXT_PUBLIC_API_URL
  // now carries.
  const auth = request.headers.get('authorization');
  if (!auth) return null;

  try {
    const res = await fetch(`${apiBase.replace(/\/+$/, '')}/org`, {
      headers: { Authorization: auth, Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
      cache: 'no-store'
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  }
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const projectId = searchParams.get('projectId');

  // --- local corpus, straight from the database -------------------------
  let stats = null;
  try {
    const where = projectId ? { projectId } : {};
    const [projects, files, chunks, questions, datasets, images, tasks] = await Promise.all([
      db.projects.count(),
      db.uploadFiles.count({ where }),
      db.chunks.count({ where }),
      db.questions.count({ where }),
      db.datasets.count({ where }),
      db.images.count({ where }).catch(() => 0),
      db.task.count({ where }).catch(() => 0)
    ]);

    // "New today" is a real delta, not a decorative number.
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    const filesToday = await db.uploadFiles
      .count({ where: { ...where, createAt: { gte: since } } })
      .catch(() => null);
    const datasetsToday = await db.datasets
      .count({ where: { ...where, createAt: { gte: since } } })
      .catch(() => null);

    stats = {
      projects,
      files,
      chunks,
      questions,
      datasets,
      images,
      tasks,
      filesToday,
      datasetsToday
    };
  } catch (err) {
    stats = { error: err.message };
  }

  // --- cluster, from the same probe the cudawebDC tab uses --------------
  let cluster = null;
  try {
    const origin = new URL(request.url).origin;
    const res = await fetch(`${origin}/api/cudawebdc/nodes`, { cache: 'no-store' });
    const data = await res.json();
    const nodes = data.nodes || [];
    const connected = nodes.filter(n => n.connected);
    cluster = {
      nodesConnected: connected.length,
      nodesTotal: nodes.length,
      hasLocalGpu: Boolean(data.hasLocalGpu),
      coordinatorReachable: !data.coordinatorError,
      coordinatorUrl: data.coordinatorUrl,
      vramTotal: connected.reduce((a, n) => a + (n.vramTotal || 0), 0),
      vramFree: connected.reduce((a, n) => a + (n.vramFree || 0), 0),
      gpuNames: connected.map(n => n.gpuName).filter(Boolean)
    };
  } catch (_) {
    cluster = null;
  }

  // --- organization -----------------------------------------------------
  const org = await fetchOrg(request);

  // --- this machine -----------------------------------------------------
  const machine = {
    hostname: os.hostname(),
    platform: `${process.platform}-${process.arch}`,
    cpuCount: os.cpus().length,
    ramTotal: os.totalmem(),
    ramFree: os.freemem(),
    uptimeSeconds: Math.floor(os.uptime())
  };

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    org: org
      ? {
          id: org.id ?? null,
          name: org.name ?? null,
          memberCount: org.member_count ?? org.memberCount ?? null,
          seats: org.seats ?? null,
          plan: org.plan ?? null,
          role: org.role ?? null
        }
      : null,
    // Explicit, so the UI can say "sign in to see organization data" rather
    // than rendering zeros that look like a real but empty organization.
    orgAvailable: Boolean(org),
    stats,
    cluster,
    machine
  });
}
