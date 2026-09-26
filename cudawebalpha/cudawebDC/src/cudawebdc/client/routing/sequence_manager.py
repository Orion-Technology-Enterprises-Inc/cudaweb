"""
cudawebdc.client.routing.sequence_manager

Builds routes and repairs them.

Shortest path over a layered graph: one layer per block, nodes are
(block, holder) pairs, edge cost is zero when consecutive blocks share a
holder (no hop) and otherwise transfer time plus RTT plus queue, power, and
instability penalties. Collapses consecutive same-holder blocks into spans.

Also owns sticky prefix affinity: sessions with the same system prompt
prefer the same route, so a future prefix cache can hit.

Design reference: ../05 section 5
"""

# TODO: build_route(model, constraints) -> Route
# TODO: repair_route(route, failed_node) -> Route
# TODO: edge_cost(...) per the cost model in ../05 section 5.
