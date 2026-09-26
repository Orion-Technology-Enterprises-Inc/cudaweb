"""
cudawebdc.server.vram_budget

How much of this GPU we are actually allowed to use.

    budget = total - display_reserve - user_headroom - kv_reservation
             - fragmentation_slack

A 16 GB laptop GPU realistically contributes 8-10 GB of weight capacity, not
16. Every capacity number we quote a customer has to come from here. Also
owns dynamic eviction: if the user launches a game, release blocks and let
the cluster re-route rather than fighting the compositor.

Design reference: ../04 section 4
"""
