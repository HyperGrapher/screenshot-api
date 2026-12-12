import hashlib
import hmac
import json
from pathlib import Path

import pytest

from screenshot_api import canonical_query, sign_query, verify_webhook

VECTORS = json.loads(
    (Path(__file__).resolve().parents[3] / "testdata/signing-vectors.json").read_text()
)


@pytest.mark.parametrize("v", VECTORS["vectors"], ids=lambda v: v["name"])
def test_shared_vectors(v: dict) -> None:
    params = [tuple(p) for p in v["params"]]
    assert canonical_query(params) == v["canonical"]
    assert sign_query(VECTORS["secret_key"], params) == v["signature"]


@pytest.mark.parametrize("v", VECTORS["webhook_vectors"], ids=lambda v: v["name"])
def test_shared_webhook_vectors(v: dict) -> None:
    secret = VECTORS["webhook_secret"]
    assert verify_webhook(v["body"], v["header"], secret, now=v["t"])
    assert not verify_webhook(v["body"] + " ", v["header"], secret, now=v["t"])


def _header(t: int, body: str, secret: str = "whsec") -> str:
    mac = hmac.new(secret.encode(), f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
    return f"t={t},v1={mac}"


BODY = '{"job_id":"j1","status":"succeeded"}'


def test_webhook_accepts_valid() -> None:
    assert verify_webhook(BODY, _header(1000, BODY), "whsec", now=1100)
    assert verify_webhook(BODY.encode(), _header(1000, BODY), "whsec", now=1000)


@pytest.mark.parametrize(
    ("body", "header", "secret", "now"),
    [
        (BODY, _header(1000, BODY, "other"), "whsec", 1000),
        (BODY + " ", _header(1000, BODY), "whsec", 1000),
        (BODY, _header(1000, BODY), "whsec", 2000),
        (BODY, "garbage", "whsec", 1000),
        (BODY, None, "whsec", 1000),
        (BODY, "t=abc,v1=zz", "whsec", 1000),
    ],
)
def test_webhook_rejects(body: str, header: str | None, secret: str, now: float) -> None:
    assert not verify_webhook(body, header, secret, now=now)
