"""
cudawebdc.server.block_selection

Which blocks this node should hold.

Local half of the placement problem: given the coordinator's assignment, the
node's VRAM budget, and what is already in the local block store, decide
what to fetch, what to keep, and what to release under pressure. Also
implements opportunistic replication - an idle node with spare VRAM warms a
replica of a span held by the least stable node in the cluster.

Design reference: ../04 section 3, ../13 section 5
"""
