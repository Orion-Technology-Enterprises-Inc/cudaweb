"""
cudawebdc.server.from_pretrained

Load one block's weights onto the device.

safetensors only - no pickle, no trust_remote_code, ever. Constructs the
module on the meta device and loads quantized weights straight to VRAM so
full-precision tensors are never materialized on the way.

Design reference: ../06 section 2, ../11 section 6
"""
