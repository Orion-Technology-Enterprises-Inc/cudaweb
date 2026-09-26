"""
cudawebdc.utils.cuda_graphs

Capture and replay the decode step.

A span of 12 blocks is several hundred tiny kernel launches per token,
and launch overhead is materially worse on Windows/WDDM. Capturing the
step per (batch size, span) and replaying it is one of the largest
wins available on this workload. Requires stable KV pointers.

Design reference: ../07 section 2, ../10 section 2
"""
