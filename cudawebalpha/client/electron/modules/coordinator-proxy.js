"use strict";

/**
 * Makes the coordinator reachable from the LAN without any administrator rights.
 *
 * The problem this solves is specific and was expensive to find. The coordinator
 * is a separate python.exe process. Windows Firewall permits inbound traffic
 * per PROGRAM, and the permission the user has already granted is for
 * cudaweb.exe - verified on a real machine: an Inbound/Allow rule for
 * cudaweb.exe covering any TCP port on the Public profile. python.exe has no
 * such rule, so every member dialling the coordinator had its SYN dropped
 * against a correct address on a running machine.
 *
 * Adding a rule for python.exe, or for the port, requires elevation: the
 * installer is unelevated and cannot do it, and prompting for UAC on every
 * install is friction that anyone can decline their way back into the failure.
 *
 * So the listener moves to the process Windows already trusts. The coordinator
 * binds loopback only; this forwards LAN connections to it from inside
 * cudaweb.exe. Nothing needs elevating, it works on a network Windows has
 * classified Public, and the Python process is no longer directly exposed -
 * which is a security improvement rather than a compromise.
 *
 * The cost is one extra hop on control-plane traffic: health checks, node
 * listings, enrollment and heartbeats. Model activations do not pass through
 * here.
 */

const net = require("net");

// What the outside world dials, and what gets published to the control plane.
const PUBLIC_PORT = 31330;
// Where the coordinator actually listens, loopback only.
const INTERNAL_PORT = 31329;

let server = null;
let listening = false;

function isRunning() {
  return Boolean(server && listening);
}

/**
 * Start forwarding PUBLIC_PORT -> 127.0.0.1:INTERNAL_PORT.
 *
 * Resolves with {ok, reason} rather than throwing: a machine that cannot open
 * the port should still run as a member, it simply cannot host.
 */
function startProxy({ publicPort = PUBLIC_PORT, internalPort = INTERNAL_PORT } = {}) {
  if (isRunning()) {
    return Promise.resolve({ ok: true, reason: "already running", publicPort, internalPort });
  }

  return new Promise((resolve) => {
    server = net.createServer((inbound) => {
      const upstream = net.connect(internalPort, "127.0.0.1");

      // Both directions, and both ends torn down together. Without the error
      // handlers a coordinator that is still starting produces an unhandled
      // ECONNREFUSED and takes the app's main process down with it.
      inbound.on("error", () => upstream.destroy());
      upstream.on("error", () => inbound.destroy());
      inbound.on("close", () => upstream.destroy());
      upstream.on("close", () => inbound.destroy());

      inbound.pipe(upstream);
      upstream.pipe(inbound);
    });

    server.on("error", (err) => {
      listening = false;
      const reason =
        err.code === "EADDRINUSE"
          ? `Port ${publicPort} is already in use by another process, so this machine cannot host the swarm.`
          : `Could not listen on ${publicPort}: ${err.message}`;
      console.warn(`[coordinator-proxy] ${reason}`);
      try {
        server.close();
      } catch {
        /* already closing */
      }
      server = null;
      resolve({ ok: false, reason, publicPort, internalPort });
    });

    // Every interface: this is the listener members actually connect to, and
    // it is owned by cudaweb.exe, which Windows already permits.
    server.listen(publicPort, "0.0.0.0", () => {
      listening = true;
      console.log(
        `[coordinator-proxy] forwarding 0.0.0.0:${publicPort} -> 127.0.0.1:${internalPort}`,
      );
      resolve({ ok: true, reason: "listening", publicPort, internalPort });
    });
  });
}

function stopProxy() {
  if (!server) return;
  try {
    server.close();
  } catch {
    /* already closing */
  }
  server = null;
  listening = false;
}

module.exports = { startProxy, stopProxy, isRunning, PUBLIC_PORT, INTERNAL_PORT };
