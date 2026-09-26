#!/usr/bin/env bash
# Production worker launch wrapper for headless Linux nodes.
#
# In a real deployment this is replaced by the systemd unit
# cudawebdc-worker@.service, which the agent manages. Kept for lab use.
#
# TODO: restart-on-failure loop, VRAM budget from the node profile,
# TODO: log rotation, and a drain-on-SIGTERM path so the node departs
# TODO: gracefully (../13 section 2).
set -euo pipefail
exec cudawebdc-server "$@"
