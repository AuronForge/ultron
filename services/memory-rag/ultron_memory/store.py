"""SQLite + FTS5 Project Memory Store for Ultron."""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .dlp import redact_secrets
from .rag import CodebaseRag


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class MemoryStore:
    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(self.db_path))
        self.conn.row_factory = sqlite3.Row
        self._init_schema()
        self.rag = CodebaseRag(self.conn)

    def close(self) -> None:
        self.conn.close()

    def _init_schema(self) -> None:
        cur = self.conn.cursor()
        cur.executescript(
            """
            CREATE TABLE IF NOT EXISTS project_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS decisions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                rationale TEXT NOT NULL,
                provider TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                status TEXT NOT NULL,
                assigned_provider TEXT,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS checkpoints (
                id TEXT PRIMARY KEY,
                summary TEXT NOT NULL,
                provider TEXT NOT NULL,
                next_steps TEXT NOT NULL,
                touched_files TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
                entity_type,
                entity_id,
                title,
                content
            );
            """
        )
        self.conn.commit()

    def _index_fts(self, entity_type: str, entity_id: str, title: str, content: str) -> None:
        self.conn.execute(
            "DELETE FROM memory_fts WHERE entity_type = ? AND entity_id = ?",
            (entity_type, entity_id),
        )
        self.conn.execute(
            "INSERT INTO memory_fts (entity_type, entity_id, title, content) VALUES (?, ?, ?, ?)",
            (entity_type, entity_id, title, content),
        )

    def set_meta(self, key: str, value: str) -> None:
        now = _utc_now()
        self.conn.execute(
            """
            INSERT INTO project_meta (key, value, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            """,
            (key, value, now),
        )
        self.conn.commit()

    def get_meta(self) -> dict[str, str]:
        rows = self.conn.execute("SELECT key, value FROM project_meta").fetchall()
        return {row["key"]: row["value"] for row in rows}

    def log_decision(self, title: str, rationale: str, provider: str | None = None) -> dict[str, Any]:
        decision_id = f"dec_{uuid.uuid4().hex[:8]}"
        now = _utc_now()
        clean_title = redact_secrets(title).sanitized
        clean_rationale = redact_secrets(rationale).sanitized
        self.conn.execute(
            "INSERT INTO decisions (id, title, rationale, provider, created_at) VALUES (?, ?, ?, ?, ?)",
            (decision_id, clean_title, clean_rationale, provider, now),
        )
        self._index_fts("decision", decision_id, clean_title, clean_rationale)
        self.conn.commit()
        return {
            "id": decision_id,
            "title": clean_title,
            "rationale": clean_rationale,
            "provider": provider,
            "created_at": now,
        }

    def upsert_task(
        self,
        title: str,
        status: str = "pending",
        assigned_provider: str | None = None,
        task_id: str | None = None,
    ) -> dict[str, Any]:
        tid = task_id or f"tsk_{uuid.uuid4().hex[:8]}"
        now = _utc_now()
        clean_title = redact_secrets(title).sanitized
        self.conn.execute(
            """
            INSERT INTO tasks (id, title, status, assigned_provider, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                status = excluded.status,
                assigned_provider = excluded.assigned_provider,
                updated_at = excluded.updated_at
            """,
            (tid, clean_title, status, assigned_provider, now),
        )
        self._index_fts("task", tid, clean_title, f"status:{status} provider:{assigned_provider or ''}")
        self.conn.commit()
        return {
            "id": tid,
            "title": clean_title,
            "status": status,
            "assigned_provider": assigned_provider,
            "updated_at": now,
        }

    def save_checkpoint(
        self,
        summary: str,
        provider: str,
        next_steps: list[str] | None = None,
        touched_files: list[str] | None = None,
    ) -> dict[str, Any]:
        cp_id = f"cp_{uuid.uuid4().hex[:8]}"
        now = _utc_now()
        clean_summary = redact_secrets(summary).sanitized
        steps = [redact_secrets(s).sanitized for s in (next_steps or [])]
        files = touched_files or []
        self.conn.execute(
            """
            INSERT INTO checkpoints (id, summary, provider, next_steps, touched_files, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (cp_id, clean_summary, provider, json.dumps(steps), json.dumps(files), now),
        )
        self._index_fts(
            "checkpoint",
            cp_id,
            f"checkpoint ({provider})",
            f"{clean_summary}\n" + "\n".join(steps) + "\n" + " ".join(files),
        )
        self.conn.commit()
        return {
            "id": cp_id,
            "summary": clean_summary,
            "provider": provider,
            "next_steps": steps,
            "touched_files": files,
            "created_at": now,
        }

    def search_memory(self, query: str, limit: int = 8) -> list[dict[str, Any]]:
        safe_query = " ".join(w for w in query.replace('"', "").split() if w)
        if not safe_query:
            return []
        rows = self.conn.execute(
            """
            SELECT entity_type, entity_id, title, content
            FROM memory_fts
            WHERE memory_fts MATCH ?
            ORDER BY rank
            LIMIT ?
            """,
            (safe_query, limit),
        ).fetchall()
        return [dict(row) for row in rows]

    def get_project_context(self, max_items: int = 10) -> dict[str, Any]:
        meta = self.get_meta()
        decisions = [
            dict(r)
            for r in self.conn.execute(
                "SELECT * FROM decisions ORDER BY created_at DESC LIMIT ?", (max_items,)
            ).fetchall()
        ]
        tasks = [
            dict(r)
            for r in self.conn.execute(
                "SELECT * FROM tasks ORDER BY updated_at DESC LIMIT ?", (max_items,)
            ).fetchall()
        ]
        checkpoints = []
        for r in self.conn.execute(
            "SELECT * FROM checkpoints ORDER BY created_at DESC LIMIT ?", (max_items,)
        ).fetchall():
            item = dict(r)
            item["next_steps"] = json.loads(item["next_steps"])
            item["touched_files"] = json.loads(item["touched_files"])
            checkpoints.append(item)

        return {
            "meta": meta,
            "decisions": decisions,
            "tasks": tasks,
            "checkpoints": checkpoints,
        }

    def prepare_handoff(self, target_provider: str, task: str) -> dict[str, Any]:
        ctx = self.get_project_context(max_items=6)
        meta = ctx["meta"]
        project_name = meta.get("project_name", "Projeto Ultron")

        lines = [
            f"# Ultron Context Pack -> {target_provider.upper()}",
            f"**Projeto:** {project_name}",
            f"**Tarefa Imediata:** {task}",
            f"**Gerado em:** {_utc_now()}",
            "",
        ]

        if meta.get("description"):
            lines.extend(["## Descrição", meta["description"], ""])

        if ctx["decisions"]:
            lines.append("## Decisões Arquiteturais Recentes")
            for d in ctx["decisions"]:
                lines.append(f"- **{d['title']}**: {d['rationale']}")
            lines.append("")

        if ctx["tasks"]:
            lines.append("## Tarefas Atuais")
            for t in ctx["tasks"]:
                prov = f" ({t['assigned_provider']})" if t["assigned_provider"] else ""
                lines.append(f"- [{t['status']}] {t['title']}{prov}")
            lines.append("")

        if ctx["checkpoints"]:
            lines.append("## Últimos Checkpoints")
            for cp in ctx["checkpoints"][:3]:
                lines.append(f"- **[{cp['provider']}]** {cp['summary']}")
                if cp["next_steps"]:
                    lines.append("  - Próximos passos: " + "; ".join(cp["next_steps"]))
                if cp["touched_files"]:
                    lines.append("  - Arquivos tocados: " + ", ".join(cp["touched_files"]))
            lines.append("")

        rag_hits = self.rag.search(task, limit=3)
        if rag_hits:
            lines.append("## Trechos Relevantes do Código (RAG Híbrido)")
            for hit in rag_hits:
                lines.append(f"### `{hit['file_path']}` (L{hit['start_line']}-L{hit['end_line']})")
                lines.append("```")
                lines.append(hit["snippet"][:1200])
                lines.append("```")
            lines.append("")

        lines.extend(
            [
                "## Instruções de Continuidade",
                "1. Respeite as decisões arquiteturais acima sem refazer trabalho já concluído.",
                "2. Foque estritamente na Tarefa Imediata.",
                "3. Ao finalizar, resuma o que foi feito, arquivos tocados e próximos passos para o próximo checkpoint do Ultron.",
            ]
        )

        raw_md = "\n".join(lines)
        dlp = redact_secrets(raw_md)
        return {
            "project_name": project_name,
            "target_provider": target_provider,
            "task": task,
            "dlp_redactions_count": dlp.redactions_count,
            "markdown": dlp.sanitized,
        }
