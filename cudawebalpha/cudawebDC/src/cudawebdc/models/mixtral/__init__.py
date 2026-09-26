"""
cudawebdc.models.mixtral

Mistral MoE. The whole MoE block is treated as one block - we do
not route individual experts across nodes. Blocks are large, and
the placement solver has to know that.

Design reference: ../06 section 5
"""
