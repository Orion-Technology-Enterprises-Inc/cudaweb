# Headless Linux worker image.
#
# This is NOT the primary distribution path - most customer machines are bare
# Windows and Linux desktops running the signed installer (see ../10). The
# container exists for lab clusters and for customers who already run the
# NVIDIA Container Toolkit.

FROM nvidia/cuda:12.6.0-runtime-ubuntu24.04

# TODO: python runtime, non-root cudawebdc user in the video/render groups,
# TODO: install the package, expose the data plane port, healthcheck against
# TODO: the agent's local control socket.

# Run with: --gpus all --network host
