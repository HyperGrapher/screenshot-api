"""URL signing and webhook verification (shared vectors: testdata/signing-vectors.json)."""

from __future__ import annotations

import hashlib
import hmac
import time
from collections.abc import Iterable

_UNRESERVED = frozenset(b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")


def _encode(s: str) -> str:
    return "".join(chr(b) if b in _UNRESERVED else f"%{b:02X}" for b in s.encode("utf-8"))


def canonical_query(params: Iterable[tuple[str, str]]) -> str:
    """Every parameter except `signature`, RFC 3986-encoded, sorted by key then value."""
    pairs = sorted((_encode(k), _encode(v)) for k, v in params if k != "signature")
    return "&".join(f"{k}={v}" for k, v in pairs)


def sign_query(secret: str, params: Iterable[tuple[str, str]]) -> str:
    return hmac.new(secret.encode(), canonical_query(params).encode(), hashlib.sha256).hexdigest()


def verify_webhook(
    body: bytes | str,
    header: str | None,
    secret: str,
    *,
    tolerance_seconds: int = 300,
    now: float | None = None,
) -> bool:
    """Check `X-Signature: t=<unix>,v1=<hex>` where v1 = HMAC-SHA256(secret, f"{t}.{body}").

    Pass the raw request body, not re-serialised JSON.
    """
    if not header:
        return False
    parts: dict[str, str] = {}
    for item in header.split(","):
        key, sep, value = item.partition("=")
        if sep:
            parts[key.strip()] = value.strip()
    try:
        t = int(parts["t"])
        got = bytes.fromhex(parts["v1"])
    except (KeyError, ValueError):
        return False
    if abs((time.time() if now is None else now) - t) > tolerance_seconds:
        return False
    raw = body.encode() if isinstance(body, str) else body
    expected = hmac.new(secret.encode(), f"{t}.".encode() + raw, hashlib.sha256).digest()
    return hmac.compare_digest(got, expected)
