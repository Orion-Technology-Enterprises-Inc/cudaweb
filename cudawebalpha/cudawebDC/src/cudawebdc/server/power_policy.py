"""
cudawebdc.server.power_policy

Battery, lid, sleep, and thermal policy.

Registers for OS power notifications (Windows power/session events, logind
inhibitors on Linux), triggers graceful departure before suspend, and feeds
power state into the routing cost model so a laptop at 20% battery is
avoided rather than merely available.

We may hold sleep for a few seconds to drain. We never keep a user's laptop
awake for cluster work without an explicit, visible opt-in.

Design reference: ../13 section 2, ../03 section 8
"""
