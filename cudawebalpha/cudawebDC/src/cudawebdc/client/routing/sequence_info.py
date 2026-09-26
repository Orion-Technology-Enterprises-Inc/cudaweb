"""
cudawebdc.client.routing.sequence_info

A cached, incrementally updated view of which nodes hold which block ranges
for one model, plus per-holder health, queue depth, and measured link cost.

Refreshed on placement change events rather than polled, so route
construction never blocks on an RPC in the request path.

Design reference: ../05 sections 5, 6
"""
