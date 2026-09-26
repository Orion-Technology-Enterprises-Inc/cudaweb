"""
cudawebdc.utils.peft

LoRA adapter storage, loading, and application per session.

Exports in standard PEFT-compatible safetensors layout - the customer
owns their adapters and can take them elsewhere. Saying that out loud is
worth more in a sales conversation than the lock-in would be worth in
retention.

Design reference: ../12 section 5
"""
