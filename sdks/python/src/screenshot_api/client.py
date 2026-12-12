"""Sync and async clients for the Screenshot API."""

from __future__ import annotations

import time
from typing import Any
from urllib.parse import quote, urlencode

import httpx

from .models import RenderOptions
from .signing import sign_query

Options = RenderOptions | dict[str, Any]


class ScreenshotError(Exception):
    """The API's `{"error": {"code", "message", "request_id"}}` envelope as an exception."""

    def __init__(
        self,
        code: str,
        message: str,
        status: int,
        request_id: str | None = None,
        retry_after: int | None = None,
    ) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.status = status
        self.request_id = request_id
        self.retry_after = retry_after


# take() and take_json() are synchronous, whatever the options say.
_SYNC: dict[str, Any] = {"async": False}


def _body(options: Options, **extra: Any) -> dict[str, Any]:
    if isinstance(options, RenderOptions):
        data = options.model_dump(mode="json", by_alias=True, exclude_unset=True, exclude_none=True)
    else:
        data = {k: v for k, v in dict(options).items() if v is not None}
    out = {**data, **extra}
    if extra.get("async") is False:
        out.pop("webhook_url", None)  # only meaningful for queued renders
    return out


def _raise_for_error(res: httpx.Response) -> None:
    if res.is_success:
        return
    code, message, request_id = "unknown_error", res.reason_phrase, res.headers.get("x-request-id")
    try:
        body = res.json()
        err = body.get("error") if isinstance(body, dict) else None
        if isinstance(err, dict):
            code = str(err.get("code", code))
            message = str(err.get("message", message))
            request_id = err.get("request_id", request_id)
        else:
            code, message = "http_error", res.text[:500] or res.reason_phrase
    except (ValueError, TypeError, AttributeError):
        pass
    retry = res.headers.get("retry-after")
    raise ScreenshotError(
        code,
        message,
        res.status_code,
        request_id,
        int(retry) if retry and retry.isdigit() else None,
    )


class _Base:
    def __init__(
        self,
        access_key: str,
        *,
        base_url: str,
        secret_key: str | None = None,
        timeout: float = 90.0,
    ) -> None:
        if not access_key:
            raise ValueError("access_key is required")
        self.access_key = access_key
        self.secret_key = secret_key
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def generate_signed_url(
        self, options: Options, *, expires_in: int | None = 3600, now: float | None = None
    ) -> str:
        """A GET URL anyone can open until it expires. Only scalar/array options fit in a query."""
        if not self.secret_key:
            raise ValueError("secret_key is required to sign URLs")
        pairs: list[tuple[str, str]] = []
        for key, value in _body(options).items():
            items = value if isinstance(value, list) else [value]
            for item in items:
                if isinstance(item, dict | list):
                    raise ValueError(f'"{key}" cannot be sent in a query string; use take()')
                pairs.append((key, str(item).lower() if isinstance(item, bool) else str(item)))
        pairs.append(("access_key", self.access_key))
        if expires_in is not None:
            pairs.append(("expires", str(int((time.time() if now is None else now) + expires_in))))
        pairs.append(("signature", sign_query(self.secret_key, pairs)))
        return f"{self.base_url}/v1/take?{urlencode(pairs)}"


class Client(_Base):
    """Blocking client. Use as a context manager or call `close()`."""

    def __init__(self, *args: Any, transport: httpx.BaseTransport | None = None, **kw: Any) -> None:
        super().__init__(*args, **kw)
        self._http = httpx.Client(
            base_url=self.base_url,
            headers={"x-access-key": self.access_key},
            timeout=self.timeout,
            transport=transport,
        )

    def __enter__(self) -> Client:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:
        self._http.close()

    def _post(self, payload: dict[str, Any]) -> httpx.Response:
        res = self._http.post("/v1/take", json=payload)
        _raise_for_error(res)
        return res

    def take(self, options: Options) -> bytes:
        return self._post(_body(options, response_type="binary", **_SYNC)).content

    def take_json(self, options: Options) -> dict[str, Any]:
        return self._post(_body(options, response_type="json", **_SYNC)).json()

    def take_async(self, options: Options, *, webhook_url: str | None = None) -> dict[str, Any]:
        extra: dict[str, Any] = {"async": True}
        if webhook_url:
            extra["webhook_url"] = webhook_url
        return self._post(_body(options, **extra)).json()

    def get_job(self, job_id: str) -> dict[str, Any]:
        res = self._http.get(f"/v1/jobs/{quote(job_id, safe='')}")
        _raise_for_error(res)
        return res.json()


class AsyncClient(_Base):
    """asyncio client with the same surface as `Client`."""

    def __init__(
        self, *args: Any, transport: httpx.AsyncBaseTransport | None = None, **kw: Any
    ) -> None:
        super().__init__(*args, **kw)
        self._http = httpx.AsyncClient(
            base_url=self.base_url,
            headers={"x-access-key": self.access_key},
            timeout=self.timeout,
            transport=transport,
        )

    async def __aenter__(self) -> AsyncClient:
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._http.aclose()

    async def _post(self, payload: dict[str, Any]) -> httpx.Response:
        res = await self._http.post("/v1/take", json=payload)
        _raise_for_error(res)
        return res

    async def take(self, options: Options) -> bytes:
        return (await self._post(_body(options, response_type="binary", **_SYNC))).content

    async def take_json(self, options: Options) -> dict[str, Any]:
        return (await self._post(_body(options, response_type="json", **_SYNC))).json()

    async def take_async(
        self, options: Options, *, webhook_url: str | None = None
    ) -> dict[str, Any]:
        extra: dict[str, Any] = {"async": True}
        if webhook_url:
            extra["webhook_url"] = webhook_url
        return (await self._post(_body(options, **extra))).json()

    async def get_job(self, job_id: str) -> dict[str, Any]:
        res = await self._http.get(f"/v1/jobs/{quote(job_id, safe='')}")
        _raise_for_error(res)
        return res.json()
