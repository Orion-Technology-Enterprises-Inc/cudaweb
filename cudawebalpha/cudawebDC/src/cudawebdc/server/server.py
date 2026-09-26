"""
cudawebdc.server.server

Worker lifecycle: enroll, probe the device, publish a capability profile,
accept block assignments, load them, serve, heartbeat, and depart
gracefully when the machine sleeps or the user pauses us.

Graceful departure is the highest-leverage reliability mechanism in the
system, because on a laptop fleet planned departures vastly outnumber
crashes.

Design reference: ../05 section 3, ../13 section 2
"""
