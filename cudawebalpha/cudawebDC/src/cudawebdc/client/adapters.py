"""
cudawebdc.client.adapters

LoRA adapter selection and per-session application.

An adapter is named per request, so many users can run different adapters
against one loaded base model at the same time. Adapter weights for a span
live on the node holding that span; this module resolves the adapter,
verifies it matches the base model hash, and carries the selection in the
session handshake.

Design reference: ../12 section 5
"""
