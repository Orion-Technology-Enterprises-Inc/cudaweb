"""
cudawebdc.server.task_pool

Continuous batching. The single highest-leverage throughput optimization in
the system.

Holds pending token-step requests across all sessions for a span and gathers
them into one batched forward pass each tick, with sessions joining and
leaving between steps. Decode is memory-bandwidth bound, so batch size 16
costs barely more than batch size 1.

Design reference: ../04 section 7
"""
