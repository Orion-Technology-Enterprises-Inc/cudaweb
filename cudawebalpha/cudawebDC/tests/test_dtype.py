"""
tests.test_dtype

Activation dtype negotiation: bf16 default, fp8 only where both
endpoints support it, int8 fallback, and quality within tolerance for
each.

Design reference: ../04 section 5
"""
