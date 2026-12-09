"""WebSocket hub: pushes live events to the admin web app and every desktop client."""
from __future__ import annotations

import asyncio
import json
from datetime import datetime

from fastapi import WebSocket


class Hub:
    def __init__(self):
        self.clients: dict[WebSocket, dict] = {}
        self.loop: asyncio.AbstractEventLoop | None = None

    async def connect(self, ws: WebSocket, user_id: int | None, role: str):
        await ws.accept()
        self.clients[ws] = {"user_id": user_id, "role": role}

    def disconnect(self, ws: WebSocket):
        self.clients.pop(ws, None)

    async def _send_all(self, msg: dict):
        data = json.dumps(msg, default=lambda o: o.isoformat() if isinstance(o, datetime) else str(o))
        dead = []
        for ws, meta in list(self.clients.items()):
            if meta["user_id"] is None:
                continue  # not signed in (or session expired): receives nothing
            to = msg.get("to_user")
            if to is not None and meta["user_id"] != to and meta["role"] == "employee":
                continue  # private notifications only reach their owner (staff still see the feed)
            try:
                await ws.send_text(data)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect(ws)

    def emit(self, event: str, **payload):
        """Thread-safe: callable from the AI worker thread or request handlers."""
        msg = {"event": event, **payload}
        if not self.loop:
            return
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is self.loop:
            self.loop.create_task(self._send_all(msg))
        else:
            asyncio.run_coroutine_threadsafe(self._send_all(msg), self.loop)

    @property
    def online(self) -> int:
        return len(self.clients)


hub = Hub()
