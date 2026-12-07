import screenshot_api


def test_version() -> None:
    assert screenshot_api.__version__ == "0.0.0"


def test_engines_match_schema() -> None:
    assert screenshot_api.ENGINES == ("chromium", "obscura")
