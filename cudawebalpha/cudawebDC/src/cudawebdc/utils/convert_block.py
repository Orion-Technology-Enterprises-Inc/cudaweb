"""
cudawebdc.utils.convert_block

Slice a model into per-block artifacts: regroup tensors by layer
index, quantize deterministically, hash, and write into the block
store.

Determinism is a hard requirement - non-reproducible quantization
breaks content addressing, which breaks dedup and peer distribution.

Design reference: ../06 sections 4, 5
"""
