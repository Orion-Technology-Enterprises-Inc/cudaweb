"""
cudawebdc.utils.auto_config

Resolve a Hugging Face repo id to a CudaWeb model manifest: read
config.json, the safetensors index, and the tokenizer; classify the
architecture against the supported-family table; fail fast and by
name if unsupported, rather than after a 40 GB download.

Design reference: ../06 sections 1, 2
"""
