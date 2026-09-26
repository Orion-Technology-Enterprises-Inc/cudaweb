"""
cudawebdc.coordinator

The parent node's control plane: enrollment, approval, membership.

One organization has one parent - the org admin's machine - and it holds this
state because of who owns it, not because of an election. See registry.py for
why that removes the consensus layer ../05 originally called for.
"""

from .registry import AuthError, EnrollmentError, Registry
from .service import CoordinatorState, make_server

__all__ = [
    "AuthError",
    "CoordinatorState",
    "EnrollmentError",
    "Registry",
    "make_server",
]
