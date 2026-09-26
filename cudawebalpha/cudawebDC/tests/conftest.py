"""
tests.conftest

Fixtures: tiny random models for CPU-only correctness runs, an
emulated multi-process cluster with shaped latency and bandwidth, and
generated test certificates.

Note: no committed peer identity fixtures. Identities are X.509 certs
issued by the cluster CA at enrollment and are generated per test run.

Design reference: ../15 section 4, ../11 section 3
"""
