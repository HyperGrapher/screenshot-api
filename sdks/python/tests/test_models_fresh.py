import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_generated_models_match_the_schema(tmp_path: Path) -> None:
    """Regenerate with scripts/generate_models.py when packages/schema changes."""
    spec = importlib.util.spec_from_file_location(
        "generate_models", ROOT / "scripts/generate_models.py"
    )
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["generate_models"] = mod
    spec.loader.exec_module(mod)
    out = tmp_path / "models.py"
    mod.generate(out)
    assert out.read_text() == (ROOT / "src/screenshot_api/models.py").read_text()
