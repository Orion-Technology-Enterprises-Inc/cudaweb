"""
cudawebdc.client.lm_head

The language modelling head and final norm, held gateway-side.

Kept local deliberately: it is one of the largest tensors in the model and
moving logits over the network every token would be far more expensive than
moving hidden states. Keeping logits in one trusted place is also what lets
sampling, constrained decoding, and tool-call parsing stay gateway-side.

Design reference: ../04 section 1, ../09 section 4
"""
