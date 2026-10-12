"""Protocol version, ports and tunables that must match on every node.

Original to CudaWeb.

Anything here that changes the wire format requires a PROTOCOL_VERSION bump and
must keep N/N-1 interoperability (../../docs/plan/10 section 6).

Cross-platform note: these port numbers are the contract between a Windows node
and a Linux node. The Windows installer (client/build/installer.nsh) and the
Debian postinst (client/build/deb/postinst) both open exactly this range, so a
fresh install on either OS is reachable on a private network with no further
configuration. Changing a port here means changing both installers.
"""

from __future__ import annotations

# --- protocol ---------------------------------------------------------------

PROTOCOL_VERSION = 2
"""Bump on any change to the control-plane or data-plane encoding.

2: nodes may declare a backend ("cuda" | "mlx" | "cpu"), a chip, capabilities
   ("spans", "engine") and engine models; heartbeat replies carry the
   organization's engine key. All optional - a v1 node is a CUDA span node.
"""

MIN_SUPPORTED_PROTOCOL = 1
"""Oldest peer protocol this build will talk to. Keep at PROTOCOL_VERSION - 1."""


# --- backends and capabilities ----------------------------------------------

BACKENDS = ("cuda", "mlx", "cpu")
"""What runs a node's work. cuda = PyTorch/Ollama on NVIDIA (the default and
the primary backend); mlx = Apple silicon through alphaweb; cpu = no
accelerator."""

DEFAULT_BACKEND = "cuda"

CAPABILITIES = ("spans", "engine")
"""spans  - holds a contiguous run of a split model's layers (block server)
engine - serves whole models itself, routed by request (as NVIDIA PAIR does)"""

MIN_APPLE_CHIP_GENERATION = 4
"""Apple M4 or later. The same floor NVIDIA PAIR sets for Apple machines."""

MLX_MEMORY_HEADROOM = 0.10
"""Fraction of an Apple node's Metal working set left unclaimed by placement.
The working set is already macOS's own recommended ceiling, so the margin is
smaller than VRAM_HEADROOM's allowance for a desktop compositor."""


# --- ports ------------------------------------------------------------------

DEFAULT_COORDINATOR_PORT = 31330
"""Control plane: enrollment, membership, placement."""

DEFAULT_GATEWAY_PORT = 31331
"""OpenAI-compatible HTTP API. What the desktop app and any SDK talks to."""

DEFAULT_DATA_PORT = 31332
"""Data plane: activation tensors between block servers. Framed binary."""

# --- network mode -------------------------------------------------------------

NETWORK_MODES = ("pair", "pair-tailscale", "tailscale")
"""Which addresses nodes advertise for block traffic, set by the org admin.

pair            local network only (the network NVIDIA PAIR pairs over)
pair-tailscale  local network to machines on the same network, Tailscale to the rest
tailscale       Tailscale overlay only
"""

DEFAULT_NETWORK_MODE = "pair-tailscale"


# --- dtype policy -----------------------------------------------------------

DEFAULT_ACTIVATION_DTYPE = "bfloat16"
"""Activations on the wire.

bf16 rather than fp16: pipeline activations on a deep model accumulate range,
and fp16 overflows on some architectures at long context. Bandwidth is
identical, so there is no reason to prefer fp16 where bf16 exists.
"""

FALLBACK_ACTIVATION_DTYPE = "float16"
"""For pre-Ampere cards (sm_75) with no bf16 support."""

DEFAULT_QUANT = "nf4"
"""Default serving format for block weights. See ../../docs/plan/06 section 4."""

MIN_COMPUTE_CAPABILITY = (7, 5)
"""Turing. Below this there is no usable bf16/int8 tensor-core path."""

BF16_MIN_COMPUTE_CAPABILITY = (8, 0)
"""Ampere."""

FP8_MIN_COMPUTE_CAPABILITY = (8, 9)
"""Ada. Blackwell (10.0 / 12.0) also qualifies."""


# --- membership / failure detection -----------------------------------------

HEARTBEAT_INTERVAL_S = 5.0
"""How often a node reports in.

Advertised on every enrollment and every heartbeat reply (as nextBeatS), and
the client beats at whatever this says. It used to be a number each side
guessed at separately - the app beat every 15 seconds against a coordinator
that expected one every 5 - so a perfectly healthy machine ran permanently at
the SUSPECT threshold.
"""

SUSPECT_AFTER_MISSES = 6
"""Missed heartbeats before a node stops receiving NEW sessions.

Existing sessions keep routing through it. A laptop that misses a beat while
its lid is closing usually comes straight back, and tearing down a route costs
far more than tolerating one slow hop.

Six beats - 30 seconds - rather than three. These nodes are desktop apps on
consumer machines, not datacentre processes: a beat is skipped whenever the
window is throttled, the machine is briefly busy, or WiFi roams between access
points. Three missed beats is inside the noise floor of that environment, and
declaring a node SUSPECT is not free - it stops being given new work.
"""

DOWN_AFTER_MISSES = 24
"""Missed heartbeats before its blocks are re-placed elsewhere.

Two minutes. Re-placing blocks means every other node re-downloads part of the
model, so the cost of calling a node dead early is far higher than the cost of
waiting - and a machine that really is gone is still noticed inside two
minutes, which is fast enough for a human watching the Organization tab.
"""

NODE_EVICT_AFTER_S = 3600.0
"""Drop a down node from the registry entirely after this long."""


# --- placement --------------------------------------------------------------

DEFAULT_VRAM_BUDGET_RATIO = 0.85
"""Fraction of free VRAM a block server may claim.

Consumer GPUs are shared with the user's desktop compositor. Claiming
everything produces a machine that cannot draw its own window manager.
"""

MIN_BLOCKS_PER_SPAN = 1
MAX_BLOCKS_PER_SPAN = 80
"""Bounds on a contiguous run of layers assigned to one node."""

REPLICATION_FACTOR = 2
"""Target holders per block range, so one laptop closing does not break a model."""


# --- sessions ---------------------------------------------------------------

SESSION_IDLE_TIMEOUT_S = 300.0
"""Release KV reservations after this much silence."""

MAX_SEQUENCE_LENGTH = 131072

DEFAULT_REQUEST_TIMEOUT_S = 120.0
CONNECT_TIMEOUT_S = 10.0


# --- transport --------------------------------------------------------------

MAX_FRAME_BYTES = 512 * 1024 * 1024
"""Hard cap on one data-plane frame. Bounds-checked before allocation."""

WIRE_MAGIC = b"CWDC"
"""Frame header magic. Cheap rejection of anything that is not ours."""
