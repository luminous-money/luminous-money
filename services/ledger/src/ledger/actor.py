"""Who a write is for, and what it came through (attribution, Lu's milestone): every change row
records both, so a transaction can say "Added by Lu for Kael".

The request's `X-User-Id` and `X-Acting-Via` are kept in a context variable for the request's
length (`Actor`, ASGI middleware), and the store reads it where it writes change rows, so nothing
between has to pass them along. `X-Acting-Via` comes from auth's check through Traefik (`app`, an
API token, a connected app) or from a service inside the stack (`lu;chat=…`); without one (a
service's own write, a script on the inside), it's null.
"""

from __future__ import annotations

from contextvars import ContextVar
from dataclasses import dataclass


@dataclass(frozen=True)
class Acting:
    user_id: str | None
    via: str | None


NOBODY = Acting(None, None)

current: ContextVar[Acting] = ContextVar("acting", default=NOBODY)


class Actor:
    """ASGI middleware: the request's actor, for the change rows its writes make."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        user = headers.get(b"x-user-id")
        via = headers.get(b"x-acting-via")
        token = current.set(
            Acting(user.decode("latin-1") if user else None, via.decode("latin-1") if via else None)
        )
        try:
            await self.app(scope, receive, send)
        finally:
            current.reset(token)
