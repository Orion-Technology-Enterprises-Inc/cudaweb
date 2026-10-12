/**
 * How this organization's machines reach each other for block traffic.
 *
 * Set by the org admin in the Organization tab and held by the admin's
 * coordinator (cudawebDC/src/cudawebdc/constants.py NETWORK_MODES), which
 * hands it to every node on each heartbeat. Pure data, so the UI can import it.
 *
 * NVIDIA PAIR pairs machines over one local network. Machines on the same
 * Wi-Fi or LAN talk to each other directly - no WireGuard encryption or relay
 * in the path - which is faster than going through Tailscale.
 */

export const NETWORK_MODES = [
  {
    id: 'pair',
    label: 'PAIR',
    allows: ['lan'],
    summary:
      'Local network only. Machines on this Wi-Fi or LAN connect directly, the same ' +
      'network NVIDIA PAIR pairs over. Machines elsewhere cannot join.'
  },
  {
    id: 'pair-tailscale',
    label: 'PAIR + Tailscale',
    allows: ['lan', 'overlay'],
    summary:
      'Machines on this network connect directly over Wi-Fi/LAN; machines on other ' +
      'networks connect over Tailscale.'
  },
  {
    id: 'tailscale',
    label: 'Tailscale only',
    allows: ['overlay'],
    summary:
      'Every machine connects over Tailscale, including ones on this network. Works from ' +
      'anywhere; slower than a direct local connection.'
  }
];

export const DEFAULT_NETWORK_MODE = 'pair-tailscale';

export function networkMode(id) {
  return NETWORK_MODES.find((m) => m.id === id) || null;
}

/** Whether an address of `kind` ('lan' | 'overlay') may be used under `mode`. */
export function modeAllows(mode, kind) {
  const found = networkMode(mode);
  return found ? found.allows.includes(kind) : true;
}
