"""
cudawebdc.server.throughput

Measure what this node can actually do: tokens/sec per block at each
quantization, achieved H2D/D2H/P2P bandwidth, and link throughput to peers.

Measured at enrollment and refreshed periodically. Never inferred from the
device name - a thermally throttled 4090 in a thin laptop is not a 4090.
These numbers are the input to the placement solver and the route cost model.

Design reference: ../03 section 8, ../14
"""
