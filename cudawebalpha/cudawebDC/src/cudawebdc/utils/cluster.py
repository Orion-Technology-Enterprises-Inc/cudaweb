"""
cudawebdc.utils.cluster

Cluster membership plumbing: enrollment handshake, certificate
storage, coordinator discovery via explicit address then mDNS then
last-known, heartbeats, and the gossip liveness digest.

mDNS is convenience only - it tells us where to attempt a mutually
authenticated handshake and grants nothing on its own.

Design reference: ../05 sections 2, 3, ../11 section 3
"""
