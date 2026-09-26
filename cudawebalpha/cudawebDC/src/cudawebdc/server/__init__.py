"""
cudawebdc.server

The side that holds blocks in VRAM and executes them.

A server owns exactly one CUDA device. It sees hidden-state tensors and
position indices - never text, token ids, logits, or user identity.

Design reference: ../02 section 3, ../11 section 5
"""
