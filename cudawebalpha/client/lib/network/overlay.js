import os from 'os';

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
const VIRTUAL_HINTS = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|Loopback|Bluetooth/i;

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
 * it only works on the same network.
 */
export function addressCandidates() {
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
        virtual: VIRTUAL_HINTS.test(name)
      });
    }
  }

  // Overlay first - it is the only kind that reaches another network. Then
  // real adapters before virtual ones.
  found.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'overlay' ? -1 : 1;
    return Number(a.virtual) - Number(b.virtual);
  });

  return found;
}

/** Candidates as host:port, best first. */
export function candidateEndpoints(port) {
  return addressCandidates().map(c => ({ ...c, endpoint: `${c.address}:${port}` }));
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
