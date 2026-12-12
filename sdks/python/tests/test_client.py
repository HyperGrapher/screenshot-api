import json
from urllib.parse import parse_qsl, urlsplit

import httpx
import pytest
import respx

from screenshot_api import AsyncClient, Client, RenderOptions, ScreenshotError, sign_query

BASE = "http://api.test"


@respx.mock
def test_take_sends_key_and_forces_binary() -> None:
    route = respx.post(f"{BASE}/v1/take").mock(
        return_value=httpx.Response(200, content=b"\x01\x02", headers={"content-type": "image/png"})
    )
    with Client("ak", base_url=BASE) as c:
        assert c.take({"url": "https://example.com"}) == b"\x01\x02"
    req = route.calls.last.request
    assert req.headers["x-access-key"] == "ak"
    assert json.loads(req.content) == {
        "url": "https://example.com",
        "async": False,
        "response_type": "binary",
    }


@respx.mock
def test_take_json_ignores_async_and_webhook() -> None:
    route = respx.post(f"{BASE}/v1/take").mock(
        return_value=httpx.Response(200, json={"url": "https://r2/x"})
    )
    with Client("ak", base_url=BASE) as c:
        c.take_json({"url": "https://example.com", "async": True, "webhook_url": "https://h.test"})
    body = json.loads(route.calls.last.request.content)
    assert body["async"] is False
    assert "webhook_url" not in body


@respx.mock
def test_typed_options_only_send_what_was_set() -> None:
    route = respx.post(f"{BASE}/v1/take").mock(return_value=httpx.Response(200, json={"url": "u"}))
    opts = RenderOptions(url="https://example.com", full_page=True)
    with Client("ak", base_url=BASE) as c:
        c.take_json(opts)
    assert json.loads(route.calls.last.request.content) == {
        "url": "https://example.com",
        "full_page": True,
        "async": False,
        "response_type": "json",
    }


@respx.mock
def test_async_and_job() -> None:
    route = respx.post(f"{BASE}/v1/take").mock(
        return_value=httpx.Response(202, json={"job_id": "j1", "status": "queued"})
    )
    respx.get(f"{BASE}/v1/jobs/j1").mock(
        return_value=httpx.Response(200, json={"job_id": "j1", "status": "queued"})
    )
    with Client("ak", base_url=BASE) as c:
        c.take_async({"url": "https://example.com"}, webhook_url="https://hook.test/x")
        assert c.get_job("j1")["job_id"] == "j1"
    assert json.loads(route.calls.last.request.content) == {
        "url": "https://example.com",
        "async": True,
        "webhook_url": "https://hook.test/x",
    }


@respx.mock
def test_error_envelope() -> None:
    respx.post(f"{BASE}/v1/take").mock(
        return_value=httpx.Response(
            429,
            headers={"retry-after": "7"},
            json={"error": {"code": "rate_limited", "message": "slow down", "request_id": "req_1"}},
        )
    )
    with Client("ak", base_url=BASE) as c, pytest.raises(ScreenshotError) as e:
        c.take({"url": "https://example.com"})
    assert (e.value.code, e.value.status, e.value.request_id, e.value.retry_after) == (
        "rate_limited",
        429,
        "req_1",
        7,
    )


@respx.mock
async def test_async_client() -> None:
    respx.post(f"{BASE}/v1/take").mock(return_value=httpx.Response(200, content=b"x"))
    async with AsyncClient("ak", base_url=BASE) as c:
        assert await c.take({"url": "https://example.com"}) == b"x"


def test_generate_signed_url_signs_what_it_emits() -> None:
    c = Client("ak", base_url=BASE, secret_key="sk")
    url = c.generate_signed_url(
        {"url": "https://example.com", "full_page": True, "hide_selectors": [".a", ".b"]},
        expires_in=60,
        now=1000,
    )
    pairs = parse_qsl(urlsplit(url).query)
    q = dict(pairs)
    assert q["expires"] == "1060" and q["access_key"] == "ak" and q["full_page"] == "true"
    assert [v for k, v in pairs if k == "hide_selectors"] == [".a", ".b"]
    unsigned = [(k, v) for k, v in pairs if k != "signature"]
    assert q["signature"] == sign_query("sk", unsigned)


def test_signed_url_guards() -> None:
    with pytest.raises(ValueError, match="secret_key"):
        Client("ak", base_url=BASE).generate_signed_url({"url": "https://e.com"})
    with pytest.raises(ValueError, match=r"take\(\)"):
        Client("ak", base_url=BASE, secret_key="sk").generate_signed_url(
            {"url": "https://e.com", "headers": {"a": "b"}}
        )


@respx.mock
def test_get_job_encodes_id() -> None:
    route = respx.get(url__regex=r"http://api\.test/v1/jobs/.*").mock(
        return_value=httpx.Response(200, json={"status": "queued"})
    )
    with Client("ak", base_url=BASE) as c:
        c.get_job("../usage")
        assert route.calls.last.request.url.raw_path == b"/v1/jobs/..%2Fusage"
        c.get_job("a?x=1#y")
        assert route.calls.last.request.url.raw_path == b"/v1/jobs/a%3Fx%3D1%23y"


def test_signed_url_skips_none() -> None:
    c = Client("ak", base_url=BASE, secret_key="sk")
    url = c.generate_signed_url({"url": "https://example.com", "selector": None}, expires_in=None)
    assert "selector" not in dict(parse_qsl(urlsplit(url).query))


@respx.mock
@pytest.mark.parametrize(
    "body", ['"Bad gateway"', "[1, 2]", '{"error": "boom"}', "<html>502</html>"]
)
def test_non_object_error_body_raises_screenshot_error(body: str) -> None:
    respx.post(f"{BASE}/v1/take").mock(return_value=httpx.Response(502, content=body.encode()))
    with Client("ak", base_url=BASE) as c, pytest.raises(ScreenshotError) as e:
        c.take({"url": "https://example.com"})
    assert e.value.status == 502
