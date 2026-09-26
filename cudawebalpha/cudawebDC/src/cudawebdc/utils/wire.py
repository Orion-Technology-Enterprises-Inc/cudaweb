"""
cudawebdc.utils.wire

The data plane frame format: fixed binary header (session id, block
range, sequence position, dtype, shape, flags, CRC) followed by a raw
payload.

No JSON, no protobuf, no pickle in the tensor path - protobuf's copy
overhead on multi-megabyte prefill payloads is measurable and pointless
when the schema is fixed. Bounds-checked and fuzzed in CI.

Design reference: ../04 section 5, ../05 section 4
"""
