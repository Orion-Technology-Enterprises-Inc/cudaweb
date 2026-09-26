"""
cudawebdc.server.block_utils

Block-level helpers: size accounting at each quantization, KV bytes per
token for the architecture's attention layout (MHA/GQA/MQA), content hash
verification, and the smoke-test forward run before a block reports ready.

Design reference: ../04 section 6, ../06 section 3
"""
