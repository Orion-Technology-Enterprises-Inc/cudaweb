"""
cudawebdc.utils.disk_cache

The content-addressed block store: immutable self-verifying blocks,
dedup across fine-tunes of a shared base, peer-servable, reference
counted with LRU eviction against a disk cap.

Filling a user's laptop SSD is a deployment-ending mistake, so the cap
is enforced and surfaced in the tray app.

Design reference: ../06 section 3
"""
