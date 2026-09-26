"""
cudawebdc.benchmarks.benchmark_inference

Decode latency and cluster throughput.

Reports TTFT and inter-token latency at p50/p90/p99 across a concurrency
sweep (1, 2, 4, 8, 16, 32, 64 sessions). The headline result is ITL
degradation from 1 to 16 concurrent sessions - if it is near-linear,
continuous batching is not working.

Design reference: ../14 sections 3, 4, 6
"""
