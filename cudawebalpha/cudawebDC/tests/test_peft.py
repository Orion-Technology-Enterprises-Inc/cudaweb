"""
tests.test_peft

Adapter loading, per-session switching, and the invariant that N
adapters over one base model do not duplicate base weights.

Design reference: ../12 section 5
"""
