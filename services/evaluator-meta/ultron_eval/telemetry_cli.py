"""CLI helper to print Ultron Meta-Harness telemetry summary as JSON."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from .evaluator import get_telemetry_summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Ultron Telemetry Summary")
    parser.add_argument("--db", required=True, help="Path to telemetry.sqlite")
    parser.add_argument("--limit", type=int, default=10)
    args = parser.parse_args()
    summary = get_telemetry_summary(Path(args.db), limit=args.limit)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
