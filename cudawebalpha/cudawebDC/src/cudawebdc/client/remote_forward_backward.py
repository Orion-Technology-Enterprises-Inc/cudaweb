"""
cudawebdc.client.remote_forward_backward

The RPC pair underneath everything: send a hidden-state tensor to a span and
get one back (forward), and send a gradient and get one back (backward).

Handles framing, dtype negotiation (bf16 default, fp8 where both ends
support it), deadlines derived from measured link latency, and failure
reporting precise enough for the session to know which span died.

Design reference: ../04 section 5, ../12 section 4
"""
