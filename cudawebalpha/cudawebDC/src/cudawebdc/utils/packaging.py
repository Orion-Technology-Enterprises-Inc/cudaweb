"""
cudawebdc.utils.packaging

Tensor serialization for the data plane: pack and unpack hidden
states and gradients with an explicit header.

No pickle. Ever. torch.save in a network path is remote code execution
with extra steps.

Design reference: ../04 section 5, ../11 section 6
"""
