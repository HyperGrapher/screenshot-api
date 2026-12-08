"""Regenerate src/screenshot_api/models.py from packages/schema's JSON Schema.

Cross-field rules (`allOf`) are dropped: the API enforces them, and they would make the generator
emit one class per rule. Run: `uv run python scripts/generate_models.py`.
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT.parents[1] / "packages/schema/generated/render-options.schema.json"
OUT = ROOT / "src/screenshot_api/models.py"


def generate(out: Path = OUT) -> None:
    schema = json.loads(SCHEMA.read_text())
    schema.pop("allOf", None)
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "render-options.schema.json"
        src.write_text(json.dumps(schema))
        subprocess.run(
            [
                sys.executable,
                "-m",
                "datamodel_code_generator",
                "--input",
                str(src),
                "--input-file-type",
                "jsonschema",
                "--output",
                str(out),
                "--output-model-type",
                "pydantic_v2.BaseModel",
                "--class-name",
                "RenderOptions",
                "--disable-timestamp",
                "--use-annotated",
                "--allow-population-by-field-name",
                "--target-python-version",
                "3.11",
            ],
            check=True,
        )


if __name__ == "__main__":
    generate()
