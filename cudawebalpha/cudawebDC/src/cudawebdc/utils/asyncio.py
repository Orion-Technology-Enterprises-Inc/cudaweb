"""
cudawebdc.utils.asyncio

Async helpers: deadline propagation, cancellation that actually
releases VRAM, and bounded task groups.

Deadlines are derived from measured link latency, not fixed constants.
A 30-second default timeout in the request path is the difference
between a 200 ms hiccup and a user watching a spinner.

Design reference: ../13 section 3
"""
