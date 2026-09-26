"""
tests.test_sequence_manager

Property tests on route construction: full coverage, hop
count bounds, contiguity preference, correct repair after a
holder is removed, and cost monotonicity.

Pure functions with rich invariants - exactly the code where a
subtle bug produces a slow cluster nobody can explain.

Design reference: ../05 section 5, ../15 section 4
"""
