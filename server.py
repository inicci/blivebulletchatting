"""
Simple backend relay for Bilibili live danmaku / super chat.
- Depends on: blivedm, websockets, aiohttp
- Install: pip install websockets aiohttp git+https://github.com/xfgryujk/blivedm.git@master
- Run: python server.py  (listens on 0.0.0.0:8001)
- Frontend connects via: ws://localhost:8001/ws?roomid=xxxxx[&owner_uid=uid][&cookie=...]
"""

import asyncio
import inspect
import json
import logging
import urllib.parse
from typing import Optional

import aiohttp
import blivedm
import blivedm.models.web as web_models
import websockets
from websockets.server import WebSocketServerProtocol, serve

logging.basicConfig(level=logging.INFO)


class ForwardHandler(blivedm.BaseHandler):
    """Forward Bilibili messages to the connected WebSocket client."""

    def __init__(self, ws: WebSocketServerProtocol, owner_uid: Optional[int] = None):
        self.ws = ws
        self.owner_uid = owner_uid

    def _fire(self, coro):
        """Run coroutine in background, avoiding 'coroutine was never awaited'."""
        loop = asyncio.get_running_loop()
        loop.create_task(coro)

    async def _safe_send(self, payload: dict):
        if self.ws.closed:
            return
        try:
            await self.ws.send(json.dumps(payload, ensure_ascii=False))
        except Exception:
            logging.exception("send payload failed")

    # BaseHandler expects sync callbacks; use _fire to dispatch async send
    def _on_connect(self, client):
        self._fire(self._safe_send({"type": "status", "message": "connected"}))

    def _on_error(self, client, exception):
        self._fire(self._safe_send({"type": "error", "message": str(exception)}))

    def _on_close(self, client):
        self._fire(self._safe_send({"type": "status", "message": "closed"}))

    def _on_danmaku(self, client, message: web_models.DanmakuMessage):
        guard_level = (
            getattr(message, "guard_level", None)
            or getattr(getattr(message, "medal", None), "guard_level", None)
            or getattr(message, "medal_guard_level", None)
            or 0
        )
        medal_obj = getattr(message, "medal", None)
        medal_name = getattr(medal_obj, "name", getattr(message, "medal_name", None))
        medal_level = getattr(medal_obj, "level", getattr(message, "medal_level", None))

        payload = {
            "type": "danmaku",
            "data": {
                "uid": getattr(message, "uid", 0),
                "uname": getattr(message, "uname", ""),
                "text": getattr(message, "msg", ""),
                "guard_level": guard_level,
                "is_admin": getattr(message, "admin", False),
                "timestamp_ms": int(getattr(message, "timestamp", 0) * 1000),
                "medal_name": medal_name,
                "medal_level": medal_level,
            },
        }
        self._fire(self._safe_send(payload))

    def _on_super_chat(self, client, message: web_models.SuperChatMessage):
        payload = {
            "type": "superchat",
            "data": {
                "id": message.id,
                "uid": message.uid,
                "uname": message.user_info.uname,
                "price": message.rmb,
                "message": message.message,
                "start_time": message.start_time,
                "end_time": message.end_time,
                "time": message.time,
            },
        }
        self._fire(self._safe_send(payload))


async def handle_ws(websocket: WebSocketServerProtocol):
    parsed = urllib.parse.urlparse(websocket.path)
    qs = urllib.parse.parse_qs(parsed.query)
    room_str = qs.get("roomid", ["0"])[0]
    owner_str = qs.get("owner_uid", ["0"])[0]
    cookie = qs.get("cookie", [""])[0]

    try:
        room_id = int(room_str)
    except ValueError:
        room_id = 0
    if room_id <= 0:
        await websocket.send(json.dumps({"type": "error", "message": "invalid roomid"}))
        await websocket.close()
        return

    owner_uid = None
    try:
        owner_uid = int(owner_str)
    except ValueError:
        owner_uid = None

    session = None
    client = None
    join_task = None
    try:
        session = aiohttp.ClientSession(headers={"cookie": cookie} if cookie else None)
        client = blivedm.BLiveClient(room_id, session=session)
        client.set_handler(ForwardHandler(websocket, owner_uid))

        # start may be sync or async depending on blivedm version
        start_ret = client.start()
        if inspect.isawaitable(start_ret):
            await start_ret

        # join may be a coroutine in newer versions; keep loop alive
        join_ret = client.join()
        if inspect.isawaitable(join_ret):
            join_task = asyncio.create_task(join_ret)

        logging.info("Connected to room %s", room_id)

        # wait for either websocket close or client loop exit
        ws_task = asyncio.create_task(websocket.wait_closed())
        if join_task:
            await asyncio.wait([ws_task, join_task], return_when=asyncio.FIRST_COMPLETED)
        else:
            await ws_task
    except Exception as exc:
        logging.exception("handler error")
        try:
            await websocket.send(json.dumps({"type": "error", "message": str(exc)}))
        except Exception:
            pass
    finally:
        if client is not None:
            try:
                stop_ret = client.stop_and_close()
                if inspect.isawaitable(stop_ret):
                    await stop_ret
            except Exception:
                pass
        if session is not None:
            await session.close()


async def main():
    host = "0.0.0.0"
    port = 8001
    logging.info("Starting danmaku relay on %s:%s", host, port)
    async with serve(handle_ws, host, port, ping_interval=20, max_size=2**20):
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
