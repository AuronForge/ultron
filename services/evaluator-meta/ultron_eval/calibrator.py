"""Meta-Harness Auto-Calibrator: computes TaskRouter boosts from historical telemetry."""

from __future__ import annotations

import argparse
import json
import sqlite3
from pathlib import Path
from typing import Any


def compute_router_calibration(
    telemetry_db_path: Path,
    baseline_score: float = 80.0,
    min_samples: int = 1,
) -> dict[str, Any]:
    """Compute per-category, per-provider score boosts (-10..+10) from telemetry history."""
    if not telemetry_db_path.exists():
        return {"boosts_by_category": {}, "provider_stats": []}

    conn = sqlite3.connect(str(telemetry_db_path))
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            """
            SELECT
                category,
                provider,
                COUNT(*) AS runs,
                AVG(total_score) AS avg_score,
                AVG(CASE WHEN decision = 'approve' THEN 1.0 ELSE 0.0 END) AS approval_rate,
                AVG(retries) AS avg_retries,
                AVG(fallback_used) AS fallback_rate
            FROM telemetry_events
            WHERE provider IN ('claude', 'codex', 'gemini', 'deepseek')
            GROUP BY category, provider
            HAVING COUNT(*) >= ?
            """,
            (min_samples,),
        ).fetchall()
    except sqlite3.Error:
        return {"boosts_by_category": {}, "provider_stats": []}
    finally:
        conn.close()

    boosts_by_category: dict[str, dict[str, float]] = {}
    provider_stats: list[dict[str, Any]] = []

    for r in rows:
        cat = r["category"]
        prov = r["provider"]
        avg_score = float(r["avg_score"])
        approval_rate = float(r["approval_rate"])
        avg_retries = float(r["avg_retries"])

        # Score delta scaled to [-10, +10], lightly penalized for retries
        raw_boost = (avg_score - baseline_score) * 0.4 + (approval_rate - 0.5) * 4.0 - avg_retries * 1.5
        clamped = round(max(-10.0, min(10.0, raw_boost)), 2)

        boosts_by_category.setdefault(cat, {})[prov] = clamped
        provider_stats.append(
            {
                "category": cat,
                "provider": prov,
                "runs": int(r["runs"]),
                "avg_score": round(avg_score, 2),
                "approval_rate": round(approval_rate, 2),
                "recommended_boost": clamped,
            }
        )

    return {
        "boosts_by_category": boosts_by_category,
        "provider_stats": provider_stats,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Ultron Meta-Harness Calibrator")
    parser.add_argument("--db", required=True, help="Path to telemetry.sqlite")
    args = parser.parse_args()
    result = compute_router_calibration(Path(args.db))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
