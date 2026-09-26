"""
cudawebdc.utils.quantization

Weight quantization: NF4-style 4-bit with double quantization and
bf16 compute as the default serving format, 8-bit, prequantized
GPTQ/AWQ passthrough, and fp8 on Ada and newer.

Also hosts the quality gate: perplexity delta against the unquantized
reference plus a task battery, run before any (model, quantization)
pair may be marked supported. Shipping a silently lobotomized model
is the fastest way to lose an account.

Design reference: ../06 section 4
"""
