"""
tests.test_block_exact_match

The most important test in the repo.

For every supported architecture, assert that block-by-block
distributed execution produces logits matching a reference
single-process transformers run within tolerance. This is what
catches a wrong rope config, a misplaced norm, or a transposed
weight - the failures that produce a model that runs and is
subtly stupid.

Design reference: ../15 section 4
"""
