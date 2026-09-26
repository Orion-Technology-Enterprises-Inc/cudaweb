"""
cudawebdc.utils.version

Version and wire protocol negotiation.

N and N-1 must interoperate, because on a laptop fleet three machines
are always offline during an update window and a partially updated
cluster still has to serve.

Design reference: ../10 section 6
"""
