"""
cudawebdc.cluster_utils

Cluster-level lookups used by both client and server: resolve a model name
to a manifest, fetch the current placement map, find holders for a block
range, and subscribe to placement changes.

This is the module that would be a DHT in a public-swarm system. It is not
one here: a CudaWeb cluster is bounded and has an elected coordinator with
replicated state, so these are cached RPCs against a consistent view.

Design reference: ../05-network-discovery-and-routing.txt sections 1, 6
"""
