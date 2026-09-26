/**
 * Peer discovery for direct node-to-node messaging.
 *
 * Messages travel straight between enrolled cudawebDC nodes. The coordinator
 * is only an address book here: it already knows which machines belong to this
 * organization, whether they are approved, and each one's `data_address`
 * (host:port for the data plane). It does not carry message traffic.
 *
 * That choice has a consequence worth stating plainly: a peer that is offline
 * cannot be reached, and there is nowhere for the message to wait. Sends to an
 * unreachable peer fail, and the UI shows them as failed rather than pretending
 * they were queued.
 *
 * Scope is one organization. The alphaweb control plane has no cross-org
 * membership, so there is no identity to resolve an outside member against.
 */

const DEFAULT_COORDINATOR = 'http://127.0.0.1:31330';

/**
 * Address of this organization's coordinator.
 *
 * Loopback is only ever right on the admin's machine, because that is the one
 * running the coordinator. Every other member used to fall back to it and get
 * nothing: an empty peer list, invisible to the swarm, and unable to fetch a
 * document from anyone. CUDAWEBDC_DISCOVERED_URL is the address the admin
 * published to the control plane, cached into this process by the discovery
 * route, and it is what makes a member's machine able to see the network at
 * all.
 *
 * Order matters, and it was wrong. NEXT_PUBLIC_CUDAWEBDC_COORDINATOR_URL is
 * set in .env to http://127.0.0.1:31330 and is therefore ALWAYS present - so
 * it beat the discovered address on every machine, and the discovery this
 * function exists to serve could never take effect. A member that had joined
 * an admin's swarm perfectly well still asked its own loopback for the node
 * list, got back a coordinator that knew only about itself, and showed an
 * empty cluster moments after successfully connecting to a real one.
 *
 * A build-time default cannot outrank something learned at run time from the
 * machine we are actually enrolled with. The private override still wins,
 * because someone setting that means it.
 */
export function coordinatorUrl() {
  return (
    // Set by an operator, deliberately, for this process.
    process.env.CUDAWEBDC_COORDINATOR_URL ||
    // Learned: published by the admin and read back through discovery, or the
    // address this machine actually enrolled and heartbeats against.
    process.env.CUDAWEBDC_DISCOVERED_URL ||
    // A compiled-in default. Correct only on the machine hosting the swarm.
    process.env.NEXT_PUBLIC_CUDAWEBDC_COORDINATOR_URL ||
    DEFAULT_COORDINATOR
  );
}

/**
 * Remember the coordinator this machine belongs to, for this process.
 *
 * Called from discovery, from a successful enrollment, and from every
 * heartbeat. The heartbeat is what makes it survive a restart without any
 * storage of its own: the credentials live in the renderer and are sent up on
 * every beat, so within a few seconds of launch the server side knows which
 * coordinator to ask - even where control-plane discovery is unavailable and
 * the machine was joined by hand with a code.
 */
export function rememberCoordinatorUrl(address) {
  if (!address) return;
  const value = String(address).trim();
  const withScheme = /^https?:\/\//i.test(value) ? value : `http://${value}`;
  process.env.CUDAWEBDC_DISCOVERED_URL = withScheme.replace(/\/+$/, '');
}

/** Port this machine listens on for inbound peer messages. */
export function peerPort() {
  // 1717 is the app's own server, which is what serves peer traffic. 31340
  // was never listened on by anything.
  return Number(process.env.CUDAWEB_PEER_PORT) || 1717;
}

/**
 * Approved nodes in this organization, excluding this machine.
 *
 * Returns { peers, error }. A coordinator that is down is not an exception -
 * it is the normal state before cudawebDC is started - so it comes back as a
 * message the UI can show beside an empty list.
 */
export async function listPeers({ timeoutMs = 1200 } = {}) {
  // Short on purpose. This is the optional LAN shortcut, polled alongside the
  // internet conversation list every few seconds, and for anyone not running
  // cudawebDC it will never answer. A four second budget meant every refresh
  // of Messages stalled for four seconds on a service that was never going to
  // reply. A coordinator on the loopback interface either answers immediately
  // or is not there.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${coordinatorUrl()}/v1/nodes`, {
      signal: controller.signal,
      headers: { accept: 'application/json' }
    });
    if (!res.ok) {
      return { peers: [], error: `Coordinator returned ${res.status}` };
    }

    const body = await res.json();
    const nodes = Array.isArray(body) ? body : body.nodes || [];
    const selfId = process.env.CUDAWEB_NODE_ID || '';

    const peers = nodes
      .filter(n => n && n.id !== selfId)
      .filter(n => String(n.state || '').toLowerCase() !== 'revoked')
      .map(n => ({
        nodeId: n.id,
        name: n.hostname || n.name || n.id,
        // The data plane address is what a direct send targets. Without it the
        // peer is discoverable but not reachable, which the UI distinguishes.
        address: n.dataAddress || n.data_address || '',
        state: n.state || 'unknown',
        // `connected` is what the coordinator actually reports; it is the
        // heartbeat liveness flag. Deriving online from state === 'approved'
        // marked long-dead nodes as reachable, because approval is permanent
        // and liveness is not.
        online: Boolean(n.connected ?? n.online ?? false)
      }));

    return { peers, error: null };
  } catch (err) {
    const reason =
      err.name === 'AbortError'
        ? `No response from the cudawebDC coordinator at ${coordinatorUrl()} within ${timeoutMs}ms`
        : `Cannot reach the cudawebDC coordinator at ${coordinatorUrl()}: ${err.message}`;
    return { peers: [], error: `${reason}. Start cudawebDC to see peers.` };
  } finally {
    clearTimeout(timer);
  }
}

/** Look one peer up by node id. */
export async function findPeer(nodeId) {
  const { peers, error } = await listPeers();
  return { peer: peers.find(p => p.nodeId === nodeId) || null, error };
}

/**
 * Deliver a message straight to a peer's data plane.
 *
 * The target is /api/messages/inbound on the peer's own app server, which is
 * the listener that actually exists. This used to POST to /peer/message, a
 * path nothing has ever served, so a direct send could only ever 404 - the
 * sending half and the receiving half were written against different URLs.
 *
 * Throws on failure, with the reason the caller should show. There is no
 * retry and no queue: with a direct transport, "the other machine is not
 * there" is a final answer, and hiding it behind a spinner would misrepresent
 * what happened.
 */
export async function deliverToPeer(peer, payload, { timeoutMs = 15000 } = {}) {
  if (!peer || !peer.address) {
    throw new Error(
      `${peer?.name || 'That peer'} has no data-plane address registered, so it cannot be reached directly. ` +
        'It needs to be enrolled and online in cudawebDC.'
    );
  }

  const base = peer.address.startsWith('http') ? peer.address : `http://${peer.address}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${base}/api/messages/inbound`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Peer refused the message (${res.status}) ${text.slice(0, 200)}`.trim());
    }
    return await res.json().catch(() => ({}));
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error(`${peer.name} did not respond within ${timeoutMs / 1000}s.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
