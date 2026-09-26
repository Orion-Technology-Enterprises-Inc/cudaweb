"""The customer-facing half of the swarm: an OpenAI-compatible API in front of
layers that live on other machines."""

from .runtime import SwarmRuntime, SwarmUnavailable
from .service import make_gateway_server

__all__ = ["SwarmRuntime", "SwarmUnavailable", "make_gateway_server"]
