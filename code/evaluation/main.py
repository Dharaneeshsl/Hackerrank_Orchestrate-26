"""Run the evaluator through the starter repository's Python entry point."""

from pathlib import Path
import subprocess
import sys


if __name__ == "__main__":
    entry_point = Path(__file__).resolve().parents[1] / "evaluate.mjs"
    raise SystemExit(subprocess.call(["node", str(entry_point), *sys.argv[1:]]))

