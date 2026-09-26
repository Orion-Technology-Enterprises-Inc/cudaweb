import { NextResponse } from 'next/server';

import pair from '@/lib/pair/pair';
import localCaller from '@/lib/utils/local-caller';

/**
 * NVIDIA PAIR on this machine.
 *
 *   GET                         what PAIR looks like here, and whether cudaweb
 *                               is registered with it as an engine
 *   POST {action:'register'}    write cudaweb's engine manifest into PAIR
 *   POST {action:'unregister'}  remove it; PAIR goes back to LM Studio
 *
 * Registration is opt-in because it takes PAIR's LM Studio slot: a machine
 * that uses LM Studio through PAIR stops doing so until it is undone. PAIR
 * reads manifests when its service starts, so both need a PAIR restart.
 *
 * Runs in the Electron main process (see electron/modules/server.js), so
 * process.execPath is the cudaweb executable PAIR should launch.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { pairStatus, registerWithPair, unregisterFromPair } = pair.default || pair;
const { fromThisMachine } = localCaller.default || localCaller;

function executablePath() {
  const app = globalThis.__cudawebElectronApp;
  if (app && app.isPackaged) return process.execPath;
  if (process.env.CUDAWEB_EXECUTABLE) return process.env.CUDAWEB_EXECUTABLE;
  return null;
}

export async function GET() {
  const status = await pairStatus();
  return NextResponse.json({ ...status, executable: executablePath() });
}

// POST writes into another program's configuration, so only this machine may
// call it - see lib/utils/local-caller.js.
export async function POST(request) {
  if (!fromThisMachine(request)) {
    return NextResponse.json({ ok: false, error: 'Only this machine can change its PAIR registration.' }, { status: 403 });
  }
  const body = await request.json().catch(() => ({}));

  if (body.action === 'unregister') {
    const result = unregisterFromPair();
    return NextResponse.json(
      { ...result, restartRequired: true, status: await pairStatus() },
      { status: result.ok ? 200 : 500 }
    );
  }

  if (body.action === 'register') {
    const exe = executablePath();
    if (!exe) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Registering with PAIR needs the installed cudaweb app (PAIR launches the ' +
            'executable). In development set CUDAWEB_EXECUTABLE to the path of cudaweb.'
        },
        { status: 409 }
      );
    }
    const result = registerWithPair(exe);
    return NextResponse.json(
      { ...result, restartRequired: true, status: await pairStatus() },
      { status: result.ok ? 200 : 409 }
    );
  }

  return NextResponse.json({ ok: false, error: 'action must be register or unregister' }, { status: 400 });
}
