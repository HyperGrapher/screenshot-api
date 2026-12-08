import screenshot_api


def test_version() -> None:
    assert screenshot_api.__version__ == "0.0.0"


def test_async_by_field_name() -> None:
    from screenshot_api import RenderOptions

    by_name = RenderOptions(url="https://example.com", async_=True)
    by_alias = RenderOptions.model_validate({"url": "https://example.com", "async": True})
    assert by_name.model_dump(by_alias=True, exclude_unset=True) == {
        "url": "https://example.com",
        "async": True,
    }
    assert by_alias.async_ is True
