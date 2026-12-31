"""Content-type aware GZip middleware for the FastAPI app.

Starlette's built-in GZipMiddleware compresses every response when the client accepts gzip,
whatever it contains. Two kinds of SONORA responses must never be compressed:

* Server-Sent Events (`text/event-stream`): the compressor holds small writes until its
  buffer fills, which would delay live job progress and log updates.
* Audio files (WAV, MP3, ...): they are already large binary payloads, may be requested as
  byte ranges, and gain nothing from gzip.

This middleware only compresses complete, single-requests text responses (JSON, HTML, JS,
CSS, text, SVG) of at least `minimum_size` bytes. Everything else passes through untouched.
"""
from __future__ import annotations

import gzip as gzip_codec
import io

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

COMPRESSIBLE_TYPES = frozenset(
    {
        "application/json",
        "application/javascript",
        "application/manifest+json",
        "application/xml",
        "image/svg+xml",
        "text/css",
        "text/html",
        "text/javascript",
        "text/plain",
        "text/xml",
    }
)


class GZipMiddleware:
    """ASGI middleware that gzips compressible 200 responses when the client accepts gzip."""

    def __init__(self, app: ASGIApp, minimum_size: int = 700, compresslevel: int = 6) -> None:
        self.app = app
        self.minimum_size = minimum_size
        self.compresslevel = compresslevel

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        if "gzip" not in headers.get("accept-encoding", "").lower():
            await self.app(scope, receive, send)
            return
        responder = _GZipResponder(self.app, self.minimum_size, compresslevel=self.compresslevel)
        await responder(scope, receive, send)


class _GZipResponder:
    def __init__(self, app: ASGIApp, minimum_size: int, compresslevel: int = 6) -> None:
        self.app = app
        self.minimum_size = minimum_size
        self.compresslevel = compresslevel
        self.send: Send
        self.initial_message: Message = {}
        self.compress = False
        self.started = False
        self.buffer = io.BytesIO()
        self.codec = gzip_codec.GzipFile(mode="wb", fileobj=self.buffer, compresslevel=compresslevel)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        self.send = send
        with self.buffer, self.codec:
            await self.app(scope, receive, self._send_with_gzip)

    @staticmethod
    def _compressible(message: Message) -> bool:
        if message["status"] != 200:
            return False
        headers = Headers(raw=message["headers"])
        if "content-encoding" in headers or "content-range" in headers:
            return False
        content_type = headers.get("content-type", "").split(";", 1)[0].strip().lower()
        return content_type in COMPRESSIBLE_TYPES

    async def _send_with_gzip(self, message: Message) -> None:
        message_type = message["type"]
        if message_type == "http.response.start":
            self.initial_message = message
            self.compress = self._compressible(message)
            if not self.compress:
                await self.send(message)
            return
        if message_type != "http.response.body" or not self.compress:
            await self.send(message)
            return

        body = message.get("body", b"")
        more_body = message.get("more_body", False)

        if not self.started:
            if len(body) < self.minimum_size and not more_body:
                # Too small to be worth compressing: release the response as it is.
                self.compress = False
                await self.send(self.initial_message)
                await self.send(message)
                return
            headers = MutableHeaders(raw=self.initial_message["headers"])
            headers["Content-Encoding"] = "gzip"
            headers.add_vary_header("Accept-Encoding")
            del headers["Content-Length"]
            self.started = True
            if not more_body:
                # Whole body in one message: compress and set the new length.
                self.codec.write(body)
                self.codec.close()
                message["body"] = self.buffer.getvalue()
                headers["Content-Length"] = str(len(message["body"]))
                await self.send(self.initial_message)
                await self.send(message)
                return
            # First chunk of a larger (static) file; the rest is compressed as it streams.
            self.codec.write(body)
            message["body"] = self.buffer.getvalue()
            self.buffer.seek(0)
            self.buffer.truncate()
            await self.send(self.initial_message)
            await self.send(message)
            return

        self.codec.write(body)
        if not more_body:
            self.codec.close()
        message["body"] = self.buffer.getvalue()
        self.buffer.seek(0)
        self.buffer.truncate()
        await self.send(message)
