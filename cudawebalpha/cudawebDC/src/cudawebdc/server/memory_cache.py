"""
cudawebdc.server.memory_cache

KV cache allocator.

Sessions declare a max context at open time and the space is RESERVED -
overcommit is not allowed, because running out of VRAM at token 3000 of a
4000-token generation is unrecoverable without a full re-prefill. Cache is
zeroed on release, not merely freed, since the next session gets the same
pages.

Pointer stability is a design requirement from day one: CUDA graph capture
of the decode step depends on it, and retrofitting it later is painful.
Paged KV on the CUDA VMM APIs is the planned successor.

Design reference: ../04 section 6, ../03 section 7, ../11 section 5
"""
