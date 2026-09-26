"""
cudawebdc.utils.hf_auth

Hugging Face token handling for gated repos.

The customer's own token, held on the customer's cluster. We never ship
an Orion token and never proxy a download on their behalf - their
license acceptance is theirs.

Design reference: ../06 sections 1, 7
"""
