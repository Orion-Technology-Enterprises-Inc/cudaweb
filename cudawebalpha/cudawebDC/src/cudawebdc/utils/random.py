"""
cudawebdc.utils.random

Seeded, reproducible randomness. Sampling seeds must be honored
across a distributed route so seed=N produces the same output twice.

Design reference: ../09 section 4
"""
