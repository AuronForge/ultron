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
        self.conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL;")
        self.conn.execute("PRAGMA busy_timeout=15000;")
        self.conn.execute("PRAGMA synchronous=NORMAL;")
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

            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                color TEXT NOT NULL DEFAULT '#00A6E2',
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active',
                last_provider TEXT,
                last_model TEXT,
                summary TEXT NOT NULL DEFAULT '',
                compacted_until_turn INTEGER NOT NULL DEFAULT 0,
                message_count INTEGER NOT NULL DEFAULT 0,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                project_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS session_messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                turn_index INTEGER NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                provider TEXT,
                model TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_session_messages_sid
                ON session_messages(session_id, turn_index);

            CREATE VIRTUAL TABLE IF NOT EXISTS session_fts USING fts5(
                session_id,
                message_id,
                role,
                content
            );
            """
        )
        # Safe additive migrations for existing SQLite databases
        cols = {row[1] for row in self.conn.execute("PRAGMA table_info(sessions)").fetchall()}
        if "is_favorite" not in cols:
            self.conn.execute("ALTER TABLE sessions ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0")
        if "project_id" not in cols:
            self.conn.execute("ALTER TABLE sessions ADD COLUMN project_id TEXT")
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

    # --- Projects & Session Organization ---

    def create_project(
        self,
        name: str,
        color: str = "#00A6E2",
        description: str = "",
    ) -> dict[str, Any]:
        pid = f"proj_{uuid.uuid4().hex[:6]}"
        now = _utc_now()
        clean_name = redact_secrets(name.strip() or "Novo Projeto").sanitized[:80]
        clean_desc = redact_secrets(description.strip()).sanitized[:240]
        safe_color = color if (isinstance(color, str) and color.startswith("#") and len(color) in (4, 7)) else "#00A6E2"
        self.conn.execute(
            """
            INSERT INTO projects (id, name, color, description, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (pid, clean_name, safe_color, clean_desc, now, now),
        )
        self.conn.commit()
        return self.get_project(pid)

    def get_project(self, project_id: str) -> dict[str, Any]:
        row = self.conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise ValueError(f"Projeto não encontrado: {project_id}")
        return dict(row)

    def list_projects(self) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """
            SELECT p.*, COUNT(s.id) AS session_count
            FROM projects p
            LEFT JOIN sessions s ON s.project_id = p.id
            GROUP BY p.id
            ORDER BY p.updated_at DESC
            """
        ).fetchall()
        return [dict(r) for r in rows]

    def update_project(
        self,
        project_id: str,
        name: str | None = None,
        color: str | None = None,
        description: str | None = None,
    ) -> dict[str, Any]:
        existing = self.get_project(project_id)
        next_name = redact_secrets(name.strip()).sanitized[:80] if name and name.strip() else existing["name"]
        next_color = (
            color
            if (isinstance(color, str) and color.startswith("#") and len(color) in (4, 7))
            else existing["color"]
        )
        next_desc = (
            redact_secrets(description.strip()).sanitized[:240]
            if description is not None
            else existing["description"]
        )
        self.conn.execute(
            "UPDATE projects SET name = ?, color = ?, description = ?, updated_at = ? WHERE id = ?",
            (next_name, next_color, next_desc, _utc_now(), project_id),
        )
        self.conn.commit()
        return self.get_project(project_id)

    def delete_project(self, project_id: str) -> dict[str, Any]:
        # Keep sessions safe by unassigning them instead of deleting chats
        self.conn.execute("UPDATE sessions SET project_id = NULL WHERE project_id = ?", (project_id,))
        cur = self.conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
        self.conn.commit()
        return {"deleted": cur.rowcount > 0, "project_id": project_id}

    def update_session_meta(
        self,
        session_id: str,
        title: str | None = None,
        is_favorite: bool | None = None,
        project_id: str | None = "__UNCHANGED__",
    ) -> dict[str, Any]:
        existing = self.get_session_meta(session_id)
        next_title = redact_secrets(title.strip()).sanitized[:120] if title and title.strip() else existing["title"]
        next_fav = int(bool(is_favorite)) if is_favorite is not None else int(existing.get("is_favorite", 0))
        next_proj = existing.get("project_id") if project_id == "__UNCHANGED__" else (project_id or None)
        self.conn.execute(
            "UPDATE sessions SET title = ?, is_favorite = ?, project_id = ?, updated_at = ? WHERE id = ?",
            (next_title, next_fav, next_proj, _utc_now(), session_id),
        )
        self.conn.commit()
        return self.get_session_meta(session_id)

    # --- Persistent Multi-Day Chat Sessions ---

    def create_session(
        self,
        title: str = "Nova Sessão",
        provider: str | None = None,
        model: str | None = None,
        project_id: str | None = None,
        is_favorite: bool = False,
    ) -> dict[str, Any]:
        sid = f"sess_{datetime.now(timezone.utc).strftime('%Y%m%d')}_{uuid.uuid4().hex[:6]}"
        now = _utc_now()
        clean_title = redact_secrets(title.strip() or "Nova Sessão").sanitized[:120]
        self.conn.execute(
            """
            INSERT INTO sessions (id, title, status, last_provider, last_model, summary, compacted_until_turn, message_count, is_favorite, project_id, created_at, updated_at)
            VALUES (?, ?, 'active', ?, ?, '', 0, 0, ?, ?, ?, ?)
            """,
            (sid, clean_title, provider, model, int(bool(is_favorite)), project_id or None, now, now),
        )
        self.conn.commit()
        return self.get_session_meta(sid)

    def get_session_meta(self, session_id: str) -> dict[str, Any]:
        row = self.conn.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
        if not row:
            raise ValueError(f"Sessão não encontrada: {session_id}")
        data = dict(row)
        data["is_favorite"] = bool(data.get("is_favorite", 0))
        return data

    def list_sessions(self, limit: int = 20) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            "SELECT * FROM sessions ORDER BY is_favorite DESC, updated_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["is_favorite"] = bool(d.get("is_favorite", 0))
            out.append(d)
        return out

    def rename_session(self, session_id: str, title: str) -> dict[str, Any]:
        clean_title = redact_secrets(title.strip() or "Sessão").sanitized[:120]
        self.conn.execute(
            "UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?",
            (clean_title, _utc_now(), session_id),
        )
        self.conn.commit()
        return self.get_session_meta(session_id)

    def delete_session(self, session_id: str) -> dict[str, Any]:
        self.conn.execute("DELETE FROM session_fts WHERE session_id = ?", (session_id,))
        self.conn.execute("DELETE FROM session_messages WHERE session_id = ?", (session_id,))
        cur = self.conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        self.conn.commit()
        return {"deleted": cur.rowcount > 0, "session_id": session_id}

    def append_session_message(
        self,
        session_id: str,
        role: str,
        content: str,
        provider: str | None = None,
        model: str | None = None,
        auto_compact_threshold: int = 12,
        keep_recent: int = 6,
    ) -> dict[str, Any]:
        sess = self.get_session_meta(session_id)
        next_turn = int(sess["message_count"]) + 1
        msg_id = f"msg_{uuid.uuid4().hex[:8]}"
        now = _utc_now()
        clean_content = redact_secrets(content).sanitized

        self.conn.execute(
            """
            INSERT INTO session_messages (id, session_id, turn_index, role, content, provider, model, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (msg_id, session_id, next_turn, role, clean_content, provider, model, now),
        )
        self.conn.execute(
            "INSERT INTO session_fts (session_id, message_id, role, content) VALUES (?, ?, ?, ?)",
            (session_id, msg_id, role, clean_content),
        )

        # Auto-title from first user message if still default
        new_title = sess["title"]
        if next_turn == 1 and role == "user" and sess["title"] in ("Nova Sessão", "Sessão"):
            new_title = clean_content.splitlines()[0][:80]

        self.conn.execute(
            """
            UPDATE sessions
            SET title = ?,
                last_provider = COALESCE(?, last_provider),
                last_model = COALESCE(?, last_model),
                message_count = ?,
                updated_at = ?
            WHERE id = ?
            """,
            (new_title, provider, model, next_turn, now, session_id),
        )
        self.conn.commit()

        # Hybrid auto-compaction when crossing threshold (every 4 messages thereafter)
        compacted = False
        if next_turn >= auto_compact_threshold and (next_turn - auto_compact_threshold) % 4 == 0:
            self.compact_session(session_id, keep_recent=keep_recent)
            compacted = True

        return {
            "id": msg_id,
            "session_id": session_id,
            "turn_index": next_turn,
            "role": role,
            "content": clean_content,
            "provider": provider,
            "model": model,
            "created_at": now,
            "auto_compacted": compacted,
        }

    def compact_session(
        self,
        session_id: str,
        keep_recent: int = 6,
        custom_summary: str | None = None,
    ) -> dict[str, Any]:
        sess = self.get_session_meta(session_id)
        rows = self.conn.execute(
            "SELECT * FROM session_messages WHERE session_id = ? ORDER BY turn_index ASC",
            (session_id,),
        ).fetchall()

        if len(rows) <= keep_recent and not custom_summary:
            return {
                "session_id": session_id,
                "compacted_messages": 0,
                "summary": sess["summary"],
            }

        older = rows[:-keep_recent] if keep_recent > 0 else rows
        compacted_until = int(older[-1]["turn_index"]) if older else int(sess["compacted_until_turn"])

        if custom_summary:
            new_summary = redact_secrets(custom_summary).sanitized
        else:
            bullets: list[str] = []
            for r in older:
                prefix = "Pedido" if r["role"] == "user" else f"Resposta ({r['provider'] or 'IA'})"
                snippet = " ".join(r["content"].split())[:180]
                bullets.append(f"- [{prefix} #{r['turn_index']}] {snippet}")
            new_summary = "\n".join(bullets[-14:])[:2400]

        self.conn.execute(
            "UPDATE sessions SET summary = ?, compacted_until_turn = ?, updated_at = ? WHERE id = ?",
            (new_summary, compacted_until, _utc_now(), session_id),
        )
        self.conn.commit()
        return {
            "session_id": session_id,
            "compacted_messages": len(older),
            "compacted_until_turn": compacted_until,
            "summary": new_summary,
        }

    def get_session_context(self, session_id: str, recent_window: int = 6, include_all: bool = False) -> dict[str, Any]:
        sess = self.get_session_meta(session_id)
        if include_all:
            msgs = [
                dict(r)
                for r in self.conn.execute(
                    "SELECT * FROM session_messages WHERE session_id = ? ORDER BY turn_index ASC",
                    (session_id,),
                ).fetchall()
            ]
        else:
            msgs = [
                dict(r)
                for r in self.conn.execute(
                    """
                    SELECT * FROM (
                        SELECT * FROM session_messages
                        WHERE session_id = ?
                        ORDER BY turn_index DESC
                        LIMIT ?
                    ) ORDER BY turn_index ASC
                    """,
                    (session_id, recent_window),
                ).fetchall()
            ]

        return {
            "session": sess,
            "summary": sess["summary"],
            "recent_messages": msgs,
            "total_messages": int(sess["message_count"]),
        }

    def search_sessions(self, query: str, limit: int = 8) -> list[dict[str, Any]]:
        safe_query = " ".join(w for w in query.replace('"', "").split() if w)
        if not safe_query:
            return []
        rows = self.conn.execute(
            """
            SELECT sf.session_id, s.title, sf.message_id, sf.role, sf.content
            FROM session_fts sf
            JOIN sessions s ON s.id = sf.session_id
            WHERE session_fts MATCH ?
            ORDER BY rank
            LIMIT ?
            """,
            (safe_query, limit),
        ).fetchall()
        return [dict(r) for r in rows]
