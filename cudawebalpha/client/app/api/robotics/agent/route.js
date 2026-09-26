import fs from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';

import { getPythonServicesPath } from '@/lib/utils/platform-paths';

/**
 * GET /api/robotics/agent            the robot agent (cudaweb_robot_agent.py)
 * GET /api/robotics/agent?file=ros2  the optional ROS 2 bridge
 *
 * Served so a robot can fetch it from the machine it is pairing with:
 *   curl -fsSL http://<host>:1717/api/robotics/agent -o cudaweb_robot_agent.py
 * Public on purpose - it is the same code for everyone and carries no secret.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FILES = {
  agent: 'cudaweb_robot_agent.py',
  ros2: 'cudaweb_ros2_bridge.py'
};

export async function GET(request) {
  const which = new URL(request.url).searchParams.get('file') || 'agent';
  const name = FILES[which];
  if (!name) return NextResponse.json({ error: 'file must be agent or ros2' }, { status: 400 });
  const file = path.join(getPythonServicesPath(), 'robotics', name);
  try {
    const body = fs.readFileSync(file);
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'text/x-python; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'no-store'
      }
    });
  } catch (err) {
    return NextResponse.json({ error: `agent not found in this build (${file})` }, { status: 500 });
  }
}
