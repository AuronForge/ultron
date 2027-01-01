"""Level 1 (Deterministic) & Level 2 (Memory Consistency) Evaluators + Telemetry."""

from __future__ import annotations

import fnmatch
import json
import re
import sqlite3
import subprocess
import uuid
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .score_engine import ScoreResult, compute_composite_score

SENSITIVE_PATTERNS = [".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "id_rsa", "id_ed25519"]
TOKEN_RE = re.compile(r"[a-zA-Z_][a-zA-Z0-9_]{2,}")


def _open_sqlite(db_path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA busy_timeout=15000;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    return conn


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _is_sensitive(path_str: str) -> bool:
    norm = path_str.replace("\\", "/")
    base = norm.split("/")[-1]
    return any(fnmatch.fnmatch(base, p) or fnmatch.fnmatch(norm, p) for p in SENSITIVE_PATTERNS)


def evaluate_level1_deterministic(
    project_root: Path,
    check_commands: list[str] | None = None,
    allowed_scope: list[str] | None = None,
    changed_files: list[str] | None = None,
) -> tuple[float, list[str]]:
    """Run deterministic checks: scope contract, sensitive files, and build/test commands."""
    score = 100.0
    diagnostics: list[str] = []

    files = changed_files
    if files is None:
        try:
            proc = subprocess.run(
                ["git", "status", "--porcelain"],
                cwd=str(project_root),
                capture_output=True,
                text=True,
                timeout=10,
            )
            if proc.returncode == 0:
                files = [line[3:].strip() for line in proc.stdout.splitlines() if len(line) > 3]
            else:
                files = []
        except Exception:
            files = []

    # 1. Sensitive file guardrail
    for f in files:
        if _is_sensitive(f):
            score -= 60.0
            diagnostics.append(f"[N1 CRITICAL] Arquivo sensível modificado: {f}")

    # 2. Scope contract check
    if allowed_scope:
        norm_scopes = [s.replace("\\", "/") for s in allowed_scope]
        out_of_scope = [
            f for f in files
            if not any(f.replace("\\", "/").startswith(prefix) for prefix in norm_scopes)
        ]
        if out_of_scope:
            penalty = min(40.0, 15.0 * len(out_of_scope))
            score -= penalty
            diagnostics.append(f"[N1 SCOPE] Arquivos fora do escopo permitido: {', '.join(out_of_scope)}")

    # 3. Build / Lint / Test commands
    cmds = check_commands or []
    for cmd in cmds:
        try:
            proc = subprocess.run(
                cmd,
                cwd=str(project_root),
                shell=True,
                capture_output=True,
                text=True,
                timeout=120,
            )
            if proc.returncode != 0:
                score -= 55.0
                snippet = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
                diagnostics.append(f"[N1 CMD FAILED] `{cmd}` -> {' | '.join(snippet)}")
            else:
                diagnostics.append(f"[N1 CMD OK] `{cmd}`")
        except subprocess.TimeoutExpired:
            score -= 55.0
            diagnostics.append(f"[N1 TIMEOUT] `{cmd}` excedeu 120s")

    return max(0.0, round(score, 2)), diagnostics


def evaluate_level2_consistency(
    task: str,
    response_text: str,
    memory_db_path: Path | None = None,
) -> tuple[float, list[str]]:
    """Evaluate response alignment against the original task and project memory decisions."""
    diagnostics: list[str] = []
    if not response_text.strip():
        return 0.0, ["[N2 EMPTY] Resposta vazia do provedor."]

    task_tokens = {t.lower() for t in TOKEN_RE.findall(task)}
    resp_tokens = {t.lower() for t in TOKEN_RE.findall(response_text)}

    overlap_ratio = len(task_tokens & resp_tokens) / max(len(task_tokens), 1)
    score = 55.0 + min(30.0, overlap_ratio * 45.0)

    if len(response_text.strip()) < 30:
        score -= 20.0
        diagnostics.append("[N2 SHORT] Resposta excessivamente curta para a tarefa.")

    # Check alignment with saved architectural decisions if memory DB exists
    if memory_db_path and memory_db_path.exists():
        try:
            conn = _open_sqlite(memory_db_path)
            rows = conn.execute("SELECT title, rationale FROM decisions ORDER BY created_at DESC LIMIT 8").fetchall()
            conn.close()
            if rows:
                dec_tokens = set()
                for title, rationale in rows:
                    dec_tokens.update(t.lower() for t in TOKEN_RE.findall(f"{title} {rationale}"))
                if dec_tokens & resp_tokens:
                    score += 15.0
                    diagnostics.append("[N2 MEMORY OK] Resposta alinhada com decisões arquiteturais registradas.")
                else:
                    diagnostics.append("[N2 MEMORY INFO] Nenhuma sobreposição direta com decisões registradas.")
        except sqlite3.Error as exc:
            diagnostics.append(f"[N2 DB WARN] Não foi possível consultar memória: {exc}")
    else:
        score += 10.0

    return min(100.0, max(0.0, round(score, 2))), diagnostics


def record_telemetry(
    telemetry_db_path: Path,
    provider: str,
    category: str,
    score: ScoreResult,
    retries: int = 0,
    fallback_used: bool = False,
    duration_ms: int = 0,
) -> str:
    telemetry_db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = _open_sqlite(telemetry_db_path)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS telemetry_events (
            id TEXT PRIMARY KEY,
            timestamp TEXT NOT NULL,
            provider TEXT NOT NULL,
            category TEXT NOT NULL,
            total_score REAL NOT NULL,
            level1_score REAL NOT NULL,
            level2_score REAL NOT NULL,
            level3_score REAL,
            decision TEXT NOT NULL,
            retries INTEGER NOT NULL,
            fallback_used INTEGER NOT NULL,
            duration_ms INTEGER NOT NULL
        )
        """
    )
    event_id = f"evt_{uuid.uuid4().hex[:8]}"
    conn.execute(
        """
        INSERT INTO telemetry_events
        (id, timestamp, provider, category, total_score, level1_score, level2_score, level3_score, decision, retries, fallback_used, duration_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            event_id,
            _utc_now(),
            provider,
            category,
            score.total,
            score.level1_deterministic,
            score.level2_consistency,
            score.level3_judge,
            score.decision,
            retries,
            1 if fallback_used else 0,
            duration_ms,
        ),
    )
    conn.commit()
    conn.close()
    return event_id


def run_evaluation_payload(payload: dict[str, Any]) -> dict[str, Any]:
    project_root = Path(payload.get("project_root", ".")).resolve()
    task = str(payload.get("task", ""))
    response_text = str(payload.get("response_text", ""))
    check_commands = payload.get("check_commands") or []
    allowed_scope = payload.get("allowed_scope") or []
    changed_files = payload.get("changed_files")
    memory_db = Path(payload["memory_db"]) if payload.get("memory_db") else project_root / ".ultron" / "memory.sqlite"
    telemetry_db = project_root / ".ultron" / "telemetry.sqlite"

    l1_score, l1_diag = evaluate_level1_deterministic(
        project_root=project_root,
        check_commands=check_commands,
        allowed_scope=allowed_scope,
        changed_files=changed_files,
    )
    l2_score, l2_diag = evaluate_level2_consistency(
        task=task,
        response_text=response_text,
        memory_db_path=memory_db,
    )

    result = compute_composite_score(
        level1=l1_score,
        level2=l2_score,
        level3=payload.get("level3_judge"),
        diagnostics=l1_diag + l2_diag,
    )

    event_id = None
    if payload.get("record_telemetry", True):
        event_id = record_telemetry(
            telemetry_db_path=telemetry_db,
            provider=str(payload.get("provider", "unknown")),
            category=str(payload.get("category", "general")),
            score=result,
            retries=int(payload.get("retries", 0)),
            fallback_used=bool(payload.get("fallback_used", False)),
            duration_ms=int(payload.get("duration_ms", 0)),
        )

    out = asdict(result)
    out["telemetry_event_id"] = event_id
    return out


def get_telemetry_summary(telemetry_db_path: Path, limit: int = 10) -> dict[str, Any]:
    if not telemetry_db_path.exists():
        return {"total_events": 0, "by_provider": [], "recent_events": []}

    conn = _open_sqlite(telemetry_db_path)
    conn.row_factory = sqlite3.Row
    try:
        try:
            total = conn.execute("SELECT COUNT(*) AS cnt FROM telemetry_events").fetchone()["cnt"]
        except sqlite3.OperationalError:
            # DB may have been created by usage_ledger before any evaluation telemetry event was recorded
            return {"total_events": 0, "by_provider": [], "recent_events": []}
        by_provider = [
            dict(r)
            for r in conn.execute(
                """
                SELECT
                    provider,
                    COUNT(*) AS runs,
                    ROUND(AVG(total_score), 2) AS avg_score,
                    SUM(CASE WHEN decision = 'approve' THEN 1 ELSE 0 END) AS approved,
                    SUM(fallback_used) AS fallbacks,
                    ROUND(AVG(duration_ms), 0) AS avg_duration_ms
                FROM telemetry_events
                GROUP BY provider
                ORDER BY avg_score DESC
                """
            ).fetchall()
        ]
        recent = [
            dict(r)
            for r in conn.execute(
                """
                SELECT id, timestamp, provider, category, total_score, level1_score, level2_score, decision, fallback_used, duration_ms
                FROM telemetry_events
                ORDER BY timestamp DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        ]
        return {
            "total_events": total,
            "by_provider": by_provider,
            "recent_events": recent,
        }
    finally:
        conn.close()
