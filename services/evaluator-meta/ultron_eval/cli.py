"""JSON stdio CLI entrypoint for Ultron Evaluator & Meta-Harness."""

from __future__ import annotations

import json
import sys

from .evaluator import run_evaluation_payload


def main() -> None:
    raw = sys.stdin.read().strip()
    if not raw:
        sys.stderr.write("Expected JSON evaluation payload on stdin.\n")
        sys.exit(1)
    payload = json.loads(raw)
    result = run_evaluation_payload(payload)
    sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
