"""
cudawebdc.benchmarks.benchmark_forward

Prefill throughput across a route: tokens/sec as a function of prompt
length, hop count, and activation dtype.

The number to watch is per-hop overhead. On a wired LAN, compute should
dominate - if network time dominates instead, the implementation has a
problem (framing copies, a synchronous copy, GIL contention).

Design reference: ../14 section 3
"""
