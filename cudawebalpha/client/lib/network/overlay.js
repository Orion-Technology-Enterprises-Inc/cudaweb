import dgram from 'dgram';
import os from 'os';

import { modeAllows } from './modes';

/**
 * Which of this machine's addresses another machine can actually reach.
 *
 * The assumption this replaces was that members share a LAN. They frequently
 * do not: two people in different parts of the country have private addresses
 * like 192.168.12.222 that are not merely firewalled from each other, they are
 * not routable at all. Publishing a LAN address in that situation produces a
 * connection failure that looks like a firewall problem and is not one - no
 * amount of opening ports on either end can make 192.168.x.y reachable from
 * another building.
 *
 * So this returns CANDIDATES rather than one address, ranked by how far they
 * reach, and the joining machine tries them in order. Same-LAN keeps working
 * exactly as before; machines on an overlay gain an address that works from
 * anywhere; and when neither applies we can say so specifically instead of
 * letting someone chase a firewall that was never the problem.
 *
 * Ranges mirror cudawebDC/src/cudawebdc/net_address.py so both sides of the
 * system agree on what counts as an overlay.
 */

// RFC 6598 carrier-grade NAT space. Tailscale hands out 100.x addresses from
// it, and it is the single strongest signal that a machine is on a managed
// overlay that will route between networks.
const OVERLAY_CIDR = { base: [100, 64, 0, 0], bits: 10 };

// Interface names that indicate a tunnel. Names vary by platform and client
// version, so they corroborate rather than decide.
const TUNNEL_HINTS = ['wg', 'tailscale', 'ts', 'tun', 'utun', 'wireguard', 'zt', 'nebula'];

// Adapters that exist on a machine but do not carry traffic to other people's
// machines. Ranked last rather than dropped: on some setups they are the path.
//
// The Linux names matter most. A Linux box running Docker - which DGX OS does
// out of the box - has docker0 at 172.17.0.1, a private address that looks
// exactly like a LAN. Advertised to a Windows peer it is unreachable, and the
// Linux node shows as enrolled but never answers for its layers.
const VIRTUAL_HINTS =
  /vEthernet|VirtualBox|VMware|Hyper-V|WSL|Loopback|Bluetooth|^docker|^br-|^virbr|^veth|^cni|^flannel|^podman|^lxc|^lxd|^vmnet|^vboxnet/i;

function toOctets(ip) {
  const parts = String(ip).split('.').map(Number);
  return parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255)
    ? parts
    : null;
}

function inCidr(ip, { base, bits }) {
  const octets = toOctets(ip);
  if (!octets) return false;
  const toInt = o => ((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3];
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (toInt(octets) & mask) === (toInt(base) & mask);
}

function looksLikeTunnel(name) {
  const lowered = String(name).toLowerCase();
  return TUNNEL_HINTS.some(hint => lowered.includes(hint));
}

/**
 * Every usable address on this machine, best first.
 *
 * kind is 'overlay' when the address will route between networks, 'lan' when
 * it only works on the same network. With a network mode (see ./modes) only
 * the kinds it allows are returned, LAN first when LAN is allowed: a machine
 * on the same network reaches it directly, which is faster than Tailscale.
 */
export function addressCandidates(mode = null) {
  const interfaces = os.networkInterfaces();
  const found = [];

  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      // 169.254.x.x means DHCP failed; it reaches nothing.
      if (net.address.startsWith('169.254.')) continue;

      const overlayRange = inCidr(net.address, OVERLAY_CIDR);
      const tunnelName = looksLikeTunnel(name);
      const overlay = overlayRange || tunnelName;

      found.push({
        address: net.address,
        interface: name,
        kind: overlay ? 'overlay' : 'lan',
        // Address range beats interface name: names differ per platform and
        // per client version, the 100.64/10 range does not.
        reason: overlayRange
          ? 'carrier-grade NAT range used by Tailscale'
          : tunnelName
            ? `interface name looks like a tunnel (${name})`
            : 'private network address',
        virtual: VIRTUAL_HINTS.test(name),
        cidr: net.cidr || null
      });
    }
  }

  // Without a mode: overlay first - it is the only kind that reaches another
  // network. With one: LAN first, since a peer that can use it is on this
  // network and an unreachable LAN candidate fails fast. Then real adapters
  // before virtual ones.
  const firstKind = mode && modeAllows(mode, 'lan') ? 'lan' : 'overlay';
  found.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === firstKind ? -1 : 1;
    return Number(a.virtual) - Number(b.virtual);
  });

  return mode ? found.filter(c => modeAllows(mode, c.kind)) : found;
}

/** Is `ip` inside the subnet of one of this machine's interfaces? */
export function onLocalNetwork(ip) {
  return addressCandidates().some(c => {
    if (c.kind !== 'lan' || !c.cidr) return false;
    const [base, bits] = c.cidr.split('/');
    return inCidr(ip, { base: toOctets(base), bits: Number(bits) });
  });
}

/**
 * Order a coordinator's published endpoints for a machine joining it.
 *
 * A LAN endpoint on this machine's own subnet is the same network: try it
 * first, it is the direct path. Then overlay. LAN endpoints on other subnets
 * last - from here they are usually another building's private address.
 */
export function orderForJoin(candidates) {
  const rank = c => {
    const host = String(c.address || '').replace(/^https?:\/\//, '').split(':')[0];
    if (c.kind !== 'overlay' && onLocalNetwork(host)) return 0;
    return c.kind === 'overlay' ? 1 : 2;
  };
  return [...candidates].sort((a, b) => rank(a) - rank(b));
}

/**
 * The local address the OS would use to reach `host`.
 *
 * Connecting a UDP socket sends nothing; it only asks the kernel to pick a
 * route, and the socket's local address is then the interface that route
 * leaves by. That is the one address the machine at `host` can definitely
 * answer - whereas ranking interfaces by name is a guess that a Docker bridge,
 * a WSL adapter or a second NIC can win. Resolves null when there is no route
 * or the host is this machine.
 */
export function routeSourceAddress(host, port = 9) {
  return new Promise((resolve) => {
    let socket;
    try {
      socket = dgram.createSocket('udp4');
    } catch (_) {
      resolve(null);
      return;
    }
    const done = (value) => {
      try {
        socket.close();
      } catch (_) {
        /* already closed */
      }
      resolve(value);
    };
    socket.on('error', () => done(null));
    try {
      socket.connect(port, host, () => {
        try {
          const { address } = socket.address();
          const usable =
            address && address !== '0.0.0.0' && !address.startsWith('127.') &&
            !address.startsWith('169.254.');
          done(usable ? address : null);
        } catch (_) {
          done(null);
        }
      });
    } catch (_) {
      done(null);
    }
  });
}

/**
 * host:port other machines should use to reach this one.
 *
 * Prefers the address that actually routes to `towardHost` (the coordinator
 * being joined) when the network mode allows its kind, then the best ranked
 * non-virtual candidate the mode allows.
 */
export async function bestDataAddress(port, towardHost = null, mode = null) {
  const ranked = addressCandidates(mode);
  if (towardHost) {
    const routed = await routeSourceAddress(towardHost);
    if (routed && (!mode || ranked.some(c => c.address === routed))) return `${routed}:${port}`;
  }
  const pick = ranked.find(c => !c.virtual) || ranked[0];
  return pick ? `${pick.address}:${port}` : '';
}

/** Candidates as host:port, best first. */
export function candidateEndpoints(port, mode = null) {
  return addressCandidates(mode).map(c => ({ ...c, endpoint: `${c.address}:${port}` }));
}

/** Is this machine on an overlay that reaches other networks? */
export function hasOverlay() {
  return addressCandidates().some(c => c.kind === 'overlay');
}

/**
 * What to tell someone whose machines cannot see each other.
 *
 * Deliberately specific about WHY, because the failure mode here is a
 * connection error that reads as a firewall problem. Two machines on
 * different networks have private addresses that are not routable between
 * them; opening ports cannot fix that, and an overlay is the actual remedy.
 */
export function reachabilityAdvice() {
  const candidates = addressCandidates();
  const overlay = candidates.find(c => c.kind === 'overlay');

  if (overlay) {
    return {
      overlay: true,
      address: overlay.address,
      message:
        `This machine is on an overlay network (${overlay.address}), so other members can ` +
        'reach it from any network.'
    };
  }

  return {
    overlay: false,
    address: candidates[0]?.address || null,
    message:
      'This machine only has a local network address, so it can be reached by machines on ' +
      'the same network but not from anywhere else. To share compute with someone on a ' +
      'different internet connection, install Tailscale on both machines and sign in to the ' +
      'same account - cudaweb detects it automatically and needs no router changes.'
  };
}
