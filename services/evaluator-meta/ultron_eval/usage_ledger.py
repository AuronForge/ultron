"""Token Economy & Quota Guard Ledger backed by .ultron/telemetry.sqlite."""

from __future__ import annotations

import argparse
import json
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

PROVIDERS = ("claude", "codex", "gemini")


def _open_sqlite(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA busy_timeout=15000;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    return conn


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _ensure_schema(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS usage_events (
            id TEXT PRIMARY KEY,
            timestamp TEXT NOT NULL,
            provider TEXT NOT NULL,
            model TEXT NOT NULL DEFAULT '',
            action TEXT NOT NULL,
            input_tokens_est INTEGER NOT NULL DEFAULT 0,
            output_tokens_est INTEGER NOT NULL DEFAULT 0,
            tokens_saved_est INTEGER NOT NULL DEFAULT 0,
            quota_hit INTEGER NOT NULL DEFAULT 0,
            note TEXT NOT NULL DEFAULT ''
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS quota_alerts (
            provider TEXT PRIMARY KEY,
            active INTEGER NOT NULL DEFAULT 0,
            reason TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.commit()


def record_usage_event(
    telemetry_db_path: Path,
    provider: str,
    action: str,
    model: str = "",
    input_tokens_est: int = 0,
    output_tokens_est: int = 0,
    tokens_saved_est: int = 0,
    quota_hit: bool = False,
    note: str = "",
) -> dict[str, Any]:
    telemetry_db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = _open_sqlite(telemetry_db_path)
    try:
        _ensure_schema(conn)
        event_id = f"use_{uuid.uuid4().hex[:8]}"
        now = _utc_now()
        prov = provider.lower() if provider else "claude"
        conn.execute(
            """
            INSERT INTO usage_events
            (id, timestamp, provider, model, action, input_tokens_est, output_tokens_est, tokens_saved_est, quota_hit, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                event_id,
                now,
                prov,
                model or "",
                action,
                max(0, int(input_tokens_est)),
                max(0, int(output_tokens_est)),
                max(0, int(tokens_saved_est)),
                1 if quota_hit else 0,
                (note or "")[:240],
            ),
        )
        if quota_hit:
            conn.execute(
                """
                INSERT INTO quota_alerts (provider, active, reason, updated_at)
                VALUES (?, 1, ?, ?)
                ON CONFLICT(provider) DO UPDATE SET active = 1, reason = excluded.reason, updated_at = excluded.updated_at
                """,
                (prov, note or "Limite de quota detectado", now),
            )
        conn.commit()
        return {"id": event_id, "timestamp": now, "provider": prov, "action": action, "quota_hit": quota_hit}
    finally:
        conn.close()


def set_quota_alert(
    telemetry_db_path: Path,
    provider: str,
    active: bool,
    reason: str = "",
) -> dict[str, Any]:
    telemetry_db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = _open_sqlite(telemetry_db_path)
    try:
        _ensure_schema(conn)
        now = _utc_now()
        prov = provider.lower()
        conn.execute(
            """
            INSERT INTO quota_alerts (provider, active, reason, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(provider) DO UPDATE SET active = excluded.active, reason = excluded.reason, updated_at = excluded.updated_at
            """,
            (prov, 1 if active else 0, reason or ("Limite de quota sinalizado" if active else ""), now),
        )
        if active:
            conn.execute(
                """
                INSERT INTO usage_events
                (id, timestamp, provider, model, action, input_tokens_est, output_tokens_est, tokens_saved_est, quota_hit, note)
                VALUES (?, ?, ?, '', 'quota_error', 0, 0, 0, 1, ?)
                """,
                (f"use_{uuid.uuid4().hex[:8]}", now, prov, reason or "Limite de quota sinalizado"),
            )
        conn.commit()
        return {"provider": prov, "active": active, "reason": reason, "updated_at": now}
    finally:
        conn.close()


def _pick_healthy_fallback(exhausted: set[str]) -> str:
    for candidate in ("gemini", "codex", "claude"):
        if candidate not in exhausted:
            return candidate
    return "gemini"


def get_usage_summary(telemetry_db_path: Path, limit: int = 15) -> dict[str, Any]:
    empty_providers = [
        {
            "provider": p,
            "runs": 0,
            "tokens_est": 0,
            "tokens_saved": 0,
            "last_model": "",
            "quota_hits": 0,
            "quota_alert_active": False,
            "quota_reason": "",
            "status": "ok",
        }
        for p in PROVIDERS
    ]
    if not telemetry_db_path.exists():
        return {
            "totals": {
                "total_events": 0,
                "total_tokens_est": 0,
                "total_tokens_saved": 0,
                "savings_pct": 0.0,
                "delegation_count": 0,
                "compact_brief_count": 0,
                "smart_launch_count": 0,
            },
            "by_provider": empty_providers,
            "active_quota_alerts": [],
            "recent_events": [],
        }

    conn = _open_sqlite(telemetry_db_path)
    conn.row_factory = sqlite3.Row
    try:
        _ensure_schema(conn)
        rows = conn.execute("SELECT * FROM usage_events ORDER BY timestamp DESC").fetchall()
        alert_rows = conn.execute("SELECT * FROM quota_alerts WHERE active = 1").fetchall()
        alerts_map = {r["provider"]: dict(r) for r in alert_rows}

        # Auto-expire quota alerts older than 4 hours
        cutoff = datetime.now(timezone.utc) - timedelta(hours=4)
        active_alerts: list[dict[str, Any]] = []
        exhausted_set: set[str] = set()
        for prov, info in list(alerts_map.items()):
            try:
                ts = datetime.fromisoformat(info["updated_at"])
                if ts.tzinfo is None:
                    ts = ts.replace(tzinfo=timezone.utc)
                if ts < cutoff:
                    del alerts_map[prov]
                    continue
            except Exception:
                pass
            exhausted_set.add(prov)

        for prov, info in alerts_map.items():
            active_alerts.append(
                {
                    "provider": prov,
                    "reason": info.get("reason") or "Limite de quota atingido",
                    "updated_at": info.get("updated_at"),
                    "recommended_fallback": _pick_healthy_fallback(exhausted_set | {prov}),
                }
            )

        stats: dict[str, dict[str, Any]] = {
            p: {
                "provider": p,
                "runs": 0,
                "tokens_est": 0,
                "tokens_saved": 0,
                "last_model": "",
                "quota_hits": 0,
                "quota_alert_active": p in alerts_map,
                "quota_reason": alerts_map[p]["reason"] if p in alerts_map else "",
                "status": "quota_exceeded" if p in alerts_map else "ok",
            }
            for p in PROVIDERS
        }

        total_tokens = 0
        total_saved = 0
        delegation_count = 0
        compact_count = 0
        smart_launch_count = 0

        for r in rows:
            prov = r["provider"]
            tok = int(r["input_tokens_est"]) + int(r["output_tokens_est"])
            saved = int(r["tokens_saved_est"])
            total_tokens += tok
            total_saved += saved
            if r["action"] == "delegate":
                delegation_count += 1
            elif r["action"] == "compact_brief":
                compact_count += 1
            elif r["action"] == "smart_launch":
                smart_launch_count += 1

            if prov in stats:
                st = stats[prov]
                st["runs"] += 1
                st["tokens_est"] += tok
                st["tokens_saved"] += saved
                st["quota_hits"] += int(r["quota_hit"])
                if not st["last_model"] and r["model"]:
                    st["last_model"] = r["model"]

        denom = total_tokens + total_saved
        savings_pct = round((total_saved / denom) * 100.0, 1) if denom > 0 else 0.0

        return {
            "totals": {
                "total_events": len(rows),
                "total_tokens_est": total_tokens,
                "total_tokens_saved": total_saved,
                "savings_pct": savings_pct,
                "delegation_count": delegation_count,
                "compact_brief_count": compact_count,
                "smart_launch_count": smart_launch_count,
            },
            "by_provider": [stats[p] for p in PROVIDERS],
            "active_quota_alerts": active_alerts,
            "recent_events": [dict(r) for r in rows[:limit]],
        }
    finally:
        conn.close()


def main() -> None:
    parser = argparse.ArgumentParser(description="Ultron Token Economy & Quota Guard Ledger")
    parser.add_argument("--db", required=True, help="Path to telemetry.sqlite")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_sum = sub.add_parser("summary")
    p_sum.add_argument("--limit", type=int, default=15)

    p_rec = sub.add_parser("record")
    p_rec.add_argument("--provider", required=True)
    p_rec.add_argument("--action", required=True)
    p_rec.add_argument("--model", default="")
    p_rec.add_argument("--input-tokens", type=int, default=0)
    p_rec.add_argument("--output-tokens", type=int, default=0)
    p_rec.add_argument("--saved-tokens", type=int, default=0)
    p_rec.add_argument("--quota-hit", action="store_true")
    p_rec.add_argument("--note", default="")

    p_alert = sub.add_parser("alert")
    p_alert.add_argument("--provider", required=True)
    p_alert.add_argument("--active", choices=["true", "false"], required=True)
    p_alert.add_argument("--reason", default="")

    args = parser.parse_args()
    db_path = Path(args.db)

    if args.cmd == "summary":
        print(json.dumps(get_usage_summary(db_path, limit=args.limit), ensure_ascii=False, indent=2))
    elif args.cmd == "record":
        res = record_usage_event(
            db_path,
            provider=args.provider,
            action=args.action,
            model=args.model,
            input_tokens_est=args.input_tokens,
            output_tokens_est=args.output_tokens,
            tokens_saved_est=args.saved_tokens,
            quota_hit=bool(args.quota_hit),
            note=args.note,
        )
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "alert":
        res = set_quota_alert(db_path, provider=args.provider, active=(args.active == "true"), reason=args.reason)
        print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
