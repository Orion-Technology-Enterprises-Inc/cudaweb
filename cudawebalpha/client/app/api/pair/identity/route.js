import { NextResponse } from 'next/server';

import clusterLib from '@/lib/pair/cluster';

/**
 * What this machine is, for other members of its NVIDIA PAIR cluster.
 *
 * Peers probe it to learn which PAIR members run cudaweb (and so can host or
 * join cudaweb's node network) and which run only PAIR or alphaweb. Public and
 * secret-free: PAIR ids and the cluster id are what PAIR itself advertises on
 * the local network.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { readCluster } = clusterLib.default || clusterLib;

export async function GET() {
  const cluster = readCluster();
  return NextResponse.json({
    app: 'cudaweb',
    // 1: joins and admits machines by PAIR identity (lib/pair/membership.js).
    pairJoin: 1,
    pairUuid: cluster?.self.uuid || null,
    clusterId: cluster?.clusterId || null
  });
}
