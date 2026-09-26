"""
cudawebdc.models.llama.speculative_model

Placeholder for speculative decoding with a small local draft model.

Deferred past v1: a real speedup, but it interacts badly with a distributed
pipeline because the draft model wants to be everywhere at once. Kept as a
named slot so the design question is not forgotten.

Design reference: ../04 section 9, ../16
"""
