"""
tests.test_recovery

Mid-request recovery: kill a node mid-decode and assert the
generation completes correctly via replica cutover or span
re-prefill, that already-streamed tokens are never retracted, and
that the stall stays within budget.

Design reference: ../13 section 4
"""
