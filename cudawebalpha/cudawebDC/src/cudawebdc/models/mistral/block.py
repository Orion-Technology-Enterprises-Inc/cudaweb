"""
cudawebdc.models.mistral.block

One mistral decoder layer, built for distributed execution: takes hidden
states in, returns hidden states out, owns no tokenizer and no head.

Must match a reference transformers run within tolerance - the numerical
correctness test is what catches a wrong rope config, a misplaced norm,
or a transposed weight, which are the failures that produce a model that
runs and is subtly stupid.

Design reference: ../15 section 4
"""
