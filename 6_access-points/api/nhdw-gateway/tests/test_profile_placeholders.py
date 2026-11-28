"""Every copy deck of every country profile resolves with no {token} left on screen.

The resolver leaves an unknown token visible on purpose, so a deck that names a key
its profile does not carry ships braces to the page. This walks bundle/profiles the
way the gateway serves it and fails on any token that survives resolution. The public
deck must also not carry the retired warehouse name.

Run: cd 6_access-points/api/nhdw-gateway && python3 tests/test_profile_placeholders.py
"""
import json
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
PROFILES = REPO / "bundle" / "profiles"
os.environ["NHDW_PROFILE_DIR"] = str(PROFILES)
sys.path.insert(0, str(HERE.parent))

from app.routes import profile as p  # noqa: E402

TOKEN = re.compile(r"\{[a-z_][a-z0-9_]*(?:\.[a-z0-9_]+)+\}")
RETIRED = ("NHDW", "National Health Data Warehouse")


def strings(node, path=""):
    if isinstance(node, dict):
        for k, v in node.items():
            if not str(k).startswith("_"):
                yield from strings(v, f"{path}.{k}")
    elif isinstance(node, list):
        for i, v in enumerate(node):
            yield from strings(v, f"{path}[{i}]")
    elif isinstance(node, str):
        yield path, node


def main() -> int:
    failures, decks = [], 0
    for prof in sorted(d for d in PROFILES.iterdir() if (d / "profile.yaml").is_file()):
        manifest = p._manifest_with_facts(prof.name)
        for deck_path in sorted((prof / "copy").glob("*.json")):
            decks += 1
            resolved = p._resolve(json.loads(deck_path.read_text(encoding="utf-8")), manifest)
            for where, text in strings(resolved):
                for tok in TOKEN.findall(text):
                    failures.append(f"{prof.name}/copy/{deck_path.name}{where}: unresolved {tok}")
                if deck_path.name == "public.json" and any(r in text for r in RETIRED):
                    failures.append(f"{prof.name}/copy/public.json{where}: retired name in {text!r}")
    for f in failures:
        print("  FAIL", f)
    print(f"{decks} decks checked, {len(failures)} problems")
    if decks == 0:
        print("  FAIL no decks found under", PROFILES)
        return 1
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
