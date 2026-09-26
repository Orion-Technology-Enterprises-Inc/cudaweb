"""
tests.test_cache

KV cache: reservation is honored, no overcommit is possible,
released pages are zeroed, and pointers stay stable across steps so
graph capture remains valid.

Design reference: ../04 section 6, ../11 section 5
"""
