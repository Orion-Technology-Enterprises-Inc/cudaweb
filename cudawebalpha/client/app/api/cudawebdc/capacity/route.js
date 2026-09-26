import { NextResponse } from 'next/server';
import os from 'os';

/**
 * How large a model this cluster can actually run.
 *
 * Three budgets, because they are genuinely different numbers:
 *
 *   vramOnly    - everything resident on GPU. Fastest, smallest ceiling.
 *   vramPlusRam - llama.cpp style: the first N layers on GPU, the rest in
 *                 system RAM, executed on CPU. Much bigger ceiling, and much
 *                 slower for the offloaded layers - but "slow" beats "will
 *                 not load", which is the alternative on a 6 GB card.
 *   cluster     - the same sum across every connected node, which is what
 *                 cudawebDC sharding buys.
 *
 * Why llama.cpp rather than accelerate's device_map="auto":
 * accelerate can also spill to CPU, but it moves whole tensors across PCIe per
 * forward pass and is punishing at generation time. llama.cpp keeps offloaded
 * layers in a CPU-side GGUF and runs them with AVX kernels, so the cost is CPU
 * throughput rather than bus round-trips. For "run a 30B on a laptop at all",
 * llama.cpp wins clearly.
 *
 * The reserves below are not arbitrary:
 *  - 15% of VRAM stays free for the desktop compositor. Claiming everything
 *    on a laptop GPU produces a machine that cannot draw its own windows.
 *  - 4 GB of system RAM stays free for the OS. Filling RAM to the brim moves
 *    the problem to the pagefile, which is far worse than one slow layer.
 */

const VRAM_RESERVE_RATIO = 0.15;
const RAM_RESERVE_BYTES = 4 * 1024 ** 3;

/** Bytes per parameter at a given quantisation. */
const BYTES_PER_PARAM = {
  f16: 2.0,
  q8_0: 1.06,
  q6_k: 0.82,
  q5_k_m: 0.7,
  q4_k_m: 0.6, // the usual default: ~4.5 bits/weight plus overhead
  q4_0: 0.56,
  q3_k_m: 0.47,
  q2_k: 0.36
};

const GB = 1024 ** 3;

/**
 * Largest model (in billions of params) that fits a byte budget, allowing
 * headroom for the KV cache and activations.
 */
function paramsForBudget(bytes, quant, contextTokens = 8192) {
  const perParam = BYTES_PER_PARAM[quant] ?? BYTES_PER_PARAM.q4_k_m;
  // KV cache scales with context and model width. This approximates it as a
  // fraction of weights, which is close enough for a capacity hint and avoids
  // needing per-architecture head/layer counts here.
  const kvOverhead = 1 + Math.min(0.35, (contextTokens / 8192) * 0.12);
  const usable = bytes / kvOverhead;
  return usable / (perParam * 1e9);
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const quant = searchParams.get('quant') || 'q4_k_m';
  const context = parseInt(searchParams.get('context') || '8192', 10);

  // Reuse the node probe so both endpoints agree on what hardware exists.
  const origin = new URL(request.url).origin;
  let nodes = [];
  try {
    const res = await fetch(`${origin}/api/cudawebdc/nodes`, { cache: 'no-store' });
    const data = await res.json();
    nodes = data.nodes || [];
  } catch (_) {
    nodes = [];
  }

  const connected = nodes.filter(n => n.connected);
  const localNode = connected.find(n => n.isSelf);

  const localVram = localNode ? localNode.vramTotal : 0;
  // Fall back to a direct reading rather than trusting the node record: a node
  // that has not reported RAM yields undefined here, and undefined propagates
  // through the arithmetic to NaN, which the UI renders as a blank or a dash
  // where a capacity should be.
  const localRam = Number(localNode?.ramTotal) > 0 ? Number(localNode.ramTotal) : os.totalmem();

  const vramBudget = Math.max(0, localVram * (1 - VRAM_RESERVE_RATIO));
  const ramBudget = Math.max(0, localRam - RAM_RESERVE_BYTES);

  const clusterVram = connected.reduce((a, n) => a + (n.vramTotal || 0), 0) * (1 - VRAM_RESERVE_RATIO);

  // Reserve OS headroom only for machines that actually reported RAM.
  //
  // The coordinator did not carry ramTotal at all, so remote nodes counted as
  // zero RAM while still costing a 4GB reserve each. Two machines therefore
  // reported LESS combined memory than one, and the headline figure was not a
  // number the cluster could deliver. Counting the reserve per reporting node
  // keeps the total honest whether or not every node has been upgraded.
  const ramNodes = connected.filter(n => Number(n.ramTotal) > 0);
  const clusterRam = ramNodes.reduce((a, n) => a + Number(n.ramTotal || 0), 0);
  const clusterRamBudget = Math.max(0, clusterRam - RAM_RESERVE_BYTES * ramNodes.length);

  const budgets = {
    vramOnly: vramBudget,
    vramPlusRam: vramBudget + ramBudget,
    cluster: clusterVram,
    clusterPlusRam: clusterVram + clusterRamBudget
  };

  const capability = Object.fromEntries(
    Object.entries(budgets).map(([k, bytes]) => [
      k,
      {
        bytes,
        gb: +(bytes / GB).toFixed(1),
        maxParamsB: +paramsForBudget(bytes, quant, context).toFixed(1)
      }
    ])
  );

  // What fraction of layers can stay on GPU - this is llama.cpp's
  // -ngl / n_gpu_layers, the single knob that decides the speed/size tradeoff.
  const gpuLayerFraction =
    budgets.vramPlusRam > 0 ? Math.min(1, budgets.vramOnly / budgets.vramPlusRam) : 0;

  return NextResponse.json({
    quant,
    context,
    nodeCount: connected.length,
    hasLocalGpu: Boolean(localNode),
    // So the UI can say what the number is built from rather than presenting a
    // cluster total that silently ignores machines yet to report memory.
    memoryReporting: {
      nodesConnected: connected.length,
      nodesReportingRam: ramNodes.length,
      clusterRamGb: +(clusterRam / GB).toFixed(1),
      clusterRamUsableGb: +(clusterRamBudget / GB).toFixed(1)
    },
    capability,
    offload: {
      // Suggested -ngl for a 32-layer model; the UI scales this by real layer
      // count once a model is chosen.
      gpuLayerFraction: +gpuLayerFraction.toFixed(3),
      suggestedGpuLayersFor32: Math.max(0, Math.floor(32 * gpuLayerFraction)),
      vramReserveRatio: VRAM_RESERVE_RATIO,
      ramReserveGb: RAM_RESERVE_BYTES / GB
    },
    note:
      'vramPlusRam uses llama.cpp CPU offload: layers beyond VRAM run in system ' +
      'RAM on the CPU. Larger models become possible but generation slows in ' +
      'proportion to how many layers are offloaded.'
  });
}
