"""Stage only application Python sources for Wrangler's module discovery."""

import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DESTINATION = ROOT / ".cloudflare-build"


def build():
    if DESTINATION.exists():
        shutil.rmtree(DESTINATION)
    DESTINATION.mkdir()
    shutil.copyfile(ROOT / "worker.py", DESTINATION / "worker.py")
    for package in ("api", "backend"):
        for source in (ROOT / package).rglob("*.py"):
            if "__pycache__" in source.parts:
                continue
            target = DESTINATION / source.relative_to(ROOT)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)


if __name__ == "__main__":
    build()
