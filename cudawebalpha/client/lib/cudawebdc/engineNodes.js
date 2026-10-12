/**
 * What a node can do, from the coordinator's listing. Pure data, so the
 * browser side can import it (lib/cudawebdc/engines.js is server-only).
 */

/**
 * Can this node hold a share of a split model?
 *
 * Nodes before protocol 2 send no capabilities and are CUDA span nodes. An
 * engine-only node - an Apple Mac through alphaweb - serves whole models and
 * has no block server to run layers with.
 */
export function canHoldSpans(node) {
  return !Array.isArray(node?.capabilities) || node.capabilities.includes('spans');
}
