"""
cudawebdc.models.llama.config

Config resolution for the llama family: map the Hub config.json onto our
manifest fields (layer count, hidden size, attention layout, rope, vocab,
context length, tied embeddings) and compute per-block VRAM and KV cost.

Design reference: ../06 sections 1, 5
"""
