"""Zero-dependency MCP (JSON-RPC 2.0 over stdio) Server for Ultron Memory & RAG."""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import subprocess
import sys
from pathlib import Path
from typing import Any

from .dlp import redact_secrets
from .store import MemoryStore

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "ultron-memory-rag", "version": "0.2.0"}

TOOLS = [
    {
        "name": "get_project_context",
        "description": "Retrieve current project metadata, architectural decisions, tasks, and recent checkpoints.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "max_items": {"type": "integer", "default": 10},
            },
        },
    },
    {
        "name": "log_decision",
        "description": "Record an architectural or technical decision in the shared project memory.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "rationale": {"type": "string"},
                "provider": {"type": "string", "enum": ["claude", "codex", "gemini"]},
            },
            "required": ["title", "rationale"],
        },
    },
    {
        "name": "upsert_task",
        "description": "Create or update a tracked task in the shared project memory.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task_id": {"type": "string"},
                "title": {"type": "string"},
                "status": {"type": "string", "enum": ["pending", "in_progress", "done", "blocked"]},
                "assigned_provider": {"type": "string", "enum": ["claude", "codex", "gemini"]},
            },
            "required": ["title"],
        },
    },
    {
        "name": "save_checkpoint",
        "description": "Save a session checkpoint so another AI provider can seamlessly resume work.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "summary": {"type": "string"},
                "provider": {"type": "string", "enum": ["claude", "codex", "gemini"]},
                "next_steps": {"type": "array", "items": {"type": "string"}},
                "touched_files": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["summary", "provider"],
        },
    },
    {
        "name": "search_memory",
        "description": "Search decisions, tasks, and checkpoints using SQLite FTS5 full-text search.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "limit": {"type": "integer", "default": 8},
            },
            "required": ["query"],
        },
    },
    {
        "name": "prepare_handoff",
        "description": "Generate a DLP-sanitized Context Pack markdown ready to hand off to another provider.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "target_provider": {"type": "string", "enum": ["claude", "codex", "gemini"]},
                "task": {"type": "string"},
            },
            "required": ["target_provider", "task"],
        },
    },
    {
        "name": "index_codebase",
        "description": "Index repository files into the hybrid RAG store (FTS5 + TF-IDF vectors) respecting .ultronignore and DLP.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "root_dir": {"type": "string"},
            },
            "required": ["root_dir"],
        },
    },
    {
        "name": "search_codebase_rag",
        "description": "Search indexed repository code using hybrid FTS5 + vector Reciprocal Rank Fusion.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "limit": {"type": "integer", "default": 6},
            },
            "required": ["query"],
        },
    },
    {
        "name": "create_session",
        "description": "Create a persistent multi-day chat session.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "provider": {"type": "string"},
                "model": {"type": "string"},
            },
        },
    },
    {
        "name": "list_sessions",
        "description": "List recent persistent chat sessions.",
        "inputSchema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "default": 20}},
        },
    },
    {
        "name": "get_session_context",
        "description": "Retrieve session metadata, compacted rolling summary, and recent messages.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string"},
                "recent_window": {"type": "integer", "default": 6},
                "include_all": {"type": "boolean", "default": False},
            },
            "required": ["session_id"],
        },
    },
    {
        "name": "append_session_message",
        "description": "Append a DLP-sanitized message turn to a persistent session with automatic hybrid compaction.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string"},
                "role": {"type": "string", "enum": ["user", "assistant", "system"]},
                "content": {"type": "string"},
                "provider": {"type": "string"},
                "model": {"type": "string"},
            },
            "required": ["session_id", "role", "content"],
        },
    },
    {
        "name": "compact_session",
        "description": "Compact older messages of a session into its rolling summary while keeping recent turns fresh.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string"},
                "keep_recent": {"type": "integer", "default": 6},
                "custom_summary": {"type": "string"},
            },
            "required": ["session_id"],
        },
    },
    {
        "name": "rename_session",
        "description": "Rename an existing session.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string"},
                "title": {"type": "string"},
            },
            "required": ["session_id", "title"],
        },
    },
    {
        "name": "delete_session",
        "description": "Permanently delete a session and its messages.",
        "inputSchema": {
            "type": "object",
            "properties": {"session_id": {"type": "string"}},
            "required": ["session_id"],
        },
    },
    {
        "name": "search_sessions",
        "description": "Search across all past chat sessions using SQLite FTS5.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "limit": {"type": "integer", "default": 8},
            },
            "required": ["query"],
        },
    },
    {
        "name": "create_project",
        "description": "Create a project folder to organize chat sessions.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "color": {"type": "string", "default": "#00A6E2"},
                "description": {"type": "string", "default": ""},
            },
            "required": ["name"],
        },
    },
    {
        "name": "list_projects",
        "description": "List all saved project folders with session counts.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "update_project",
        "description": "Rename or update color/description of a project folder.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "project_id": {"type": "string"},
                "name": {"type": "string"},
                "color": {"type": "string"},
                "description": {"type": "string"},
            },
            "required": ["project_id"],
        },
    },
    {
        "name": "delete_project",
        "description": "Delete a project folder while keeping its sessions intact.",
        "inputSchema": {
            "type": "object",
            "properties": {"project_id": {"type": "string"}},
            "required": ["project_id"],
        },
    },
    {
        "name": "update_session_meta",
        "description": "Update session title, favorite flag, or project assignment.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "session_id": {"type": "string"},
                "title": {"type": "string"},
                "is_favorite": {"type": "boolean"},
                "project_id": {"type": ["string", "null"]},
            },
            "required": ["session_id"],
        },
    },
    {
        "name": "ultron_compact_brief",
        "description": "Return a token-efficient, DLP-sanitized project & session brief (summary, top decisions, latest checkpoint, optional RAG hits) to save prompt tokens.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "Optional current task to pull top RAG snippets."},
                "max_chars": {"type": "integer", "default": 1800},
            },
        },
    },
    {
        "name": "ultron_recommend_model",
        "description": "Use Ultron Meta-Harness telemetry and task complexity heuristics to recommend the most cost-effective provider and Claude model tier (haiku/sonnet/opus) to save tokens.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task": {"type": "string"},
                "provider": {"type": "string", "enum": ["claude", "codex", "gemini"], "default": "claude"},
                "large_context": {"type": "boolean", "default": False},
            },
            "required": ["task"],
        },
    },
    {
        "name": "ultron_delegate",
        "description": "Delegate an isolated subtask to another configured AI provider (codex, gemini, or claude) via Ultron CLI and return a concise DLP-sanitized answer to save Claude context & quota.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "provider": {"type": "string", "enum": ["codex", "gemini", "claude"]},
                "task": {"type": "string"},
                "model": {"type": "string"},
            },
            "required": ["provider", "task"],
        },
    },
]


def _load_telemetry_boosts(project_root: Path) -> dict[str, float]:
    db_path = project_root / ".ultron" / "telemetry.sqlite"
    if not db_path.exists():
        return {}
    try:
        conn = sqlite3.connect(str(db_path))
        cur = conn.execute(
            "SELECT provider, AVG(total_score), COUNT(*) FROM telemetry_events GROUP BY provider"
        )
        rows = cur.fetchall()
        conn.close()
        boosts: dict[str, float] = {}
        for provider, avg_score, count in rows:
            if provider and count and avg_score is not None:
                # Center around 80 -> +-6 boost capped
                delta = max(-6.0, min(6.0, (float(avg_score) - 80.0) * 0.25))
                boosts[str(provider)] = round(delta, 2)
        return boosts
    except Exception:
        return {}


def _recommend_model(project_root: Path, task: str, provider: str = "claude", large_context: bool = False) -> dict[str, Any]:
    text = task.lower()
    if large_context or re.search(r"reposit[oó]rio inteiro|logs? grandes?|muitos arquivos|large context|codebase|monorepo", text):
        category = "large-context"
    elif re.search(r"arquitetura|design|sistema|rfc|planejar|blueprint|escalabilidade|seguran[cç]a|security", text):
        category = "architecture"
    elif re.search(r"refator|migra[cç][aã]o|reestrutur|otimiz", text):
        category = "refactoring"
    elif re.search(r"bug|erro|corrigir|fix|crash|stack ?trace|debug|falha", text):
        category = "debugging"
    elif re.search(r"teste|test|unit[aá]rio|integra[cç][aã]o|e2e|coverage", text):
        category = "testing"
    elif re.search(r"doc|readme|explicar|resumir|guia|tutorial|mensagem|texto|commit|lint|format|renomear|typo", text):
        category = "fast-simple"
    elif re.search(r"implement|criar|construir|endpoint|feature|componente|api", text):
        category = "implementation"
    else:
        category = "general"

    # Claude tier selection for token economy
    if category in ("fast-simple",):
        claude_tier = "haiku"
        savings_hint = "~70-80% economia de tokens vs Sonnet/Opus"
    elif category in ("architecture", "refactoring"):
        claude_tier = "opus"
        savings_hint = "Raciocínio profundo reservado para arquitetura/refatoração crítica"
    else:
        claude_tier = "sonnet"
        savings_hint = "Equilíbrio ideal entre custo de tokens e qualidade de código"

    # Cross-provider recommendation with Meta-Harness telemetry boosts
    base_scores = {
        "claude": {"architecture": 95, "refactoring": 95, "implementation": 94, "debugging": 93, "testing": 88, "fast-simple": 89, "large-context": 84, "general": 90},
        "codex": {"architecture": 91, "refactoring": 90, "implementation": 92, "debugging": 92, "testing": 94, "fast-simple": 87, "large-context": 82, "general": 89},
        "gemini": {"architecture": 89, "refactoring": 88, "implementation": 88, "debugging": 87, "testing": 87, "fast-simple": 94, "large-context": 97, "general": 88},
    }
    boosts = _load_telemetry_boosts(project_root)
    ranking = []
    for p, cat_map in base_scores.items():
        score = min(100.0, max(0.0, cat_map[category] + boosts.get(p, 0.0)))
        ranking.append({"provider": p, "score": round(score, 1), "telemetry_boost": boosts.get(p, 0.0)})
    ranking.sort(key=lambda x: x["score"], reverse=True)

    return {
        "category": category,
        "recommended_provider": ranking[0]["provider"],
        "provider_ranking": ranking,
        "recommended_claude_model": claude_tier,
        "token_savings_hint": savings_hint,
        "meta_harness_boosts": boosts,
        "requested_provider": provider,
    }


def _record_usage_sqlite(
    project_root: Path,
    provider: str,
    action: str,
    input_tokens: int = 0,
    output_tokens: int = 0,
    tokens_saved: int = 0,
    note: str = "",
) -> None:
    try:
        from datetime import datetime, timezone
        import uuid

        db_path = project_root / ".ultron" / "telemetry.sqlite"
        db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(db_path))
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
            INSERT INTO usage_events
            (id, timestamp, provider, model, action, input_tokens_est, output_tokens_est, tokens_saved_est, quota_hit, note)
            VALUES (?, ?, ?, '', ?, ?, ?, ?, 0, ?)
            """,
            (
                f"use_{uuid.uuid4().hex[:8]}",
                datetime.now(timezone.utc).isoformat(),
                provider,
                action,
                max(0, int(input_tokens)),
                max(0, int(output_tokens)),
                max(0, int(tokens_saved)),
                note[:240],
            ),
        )
        conn.commit()
        conn.close()
    except Exception:
        pass


def _build_compact_brief(store: MemoryStore, project_root: Path, task: str | None = None, max_chars: int = 1800) -> dict[str, Any]:
    ctx = store.get_project_context(max_items=5)
    sessions = store.list_sessions(limit=3)
    parts: list[str] = []

    meta = ctx.get("meta") or {}
    if meta.get("project_name"):
        parts.append(f"Projeto: {meta.get('project_name')} — {meta.get('description', '')}".strip(" —"))

    if sessions:
        latest = sessions[0]
        sctx = store.get_session_context(latest["id"], recent_window=3)
        parts.append(f"Última sessão ({latest['id']}, {latest.get('last_provider') or '?'}): {latest.get('title')}")
        if sctx.get("session", {}).get("summary"):
            parts.append(f"Resumo compactado: {sctx['session']['summary']}")

    decisions = ctx.get("decisions") or []
    if decisions:
        dec_lines = [f"- {d['title']}: {d['rationale'][:120]}" for d in decisions[:4]]
        parts.append("Decisões ativas:\n" + "\n".join(dec_lines))

    checkpoints = ctx.get("checkpoints") or []
    if checkpoints:
        cp = checkpoints[0]
        parts.append(f"Último checkpoint ({cp.get('provider', '?')}): {cp.get('summary', '')[:220]}")

    rag_hits: list[dict[str, Any]] = []
    if task:
        try:
            rag_hits = store.rag.search(query=task, limit=3)
            if rag_hits:
                hit_lines = [f"- {h.get('file_path', '?')}: {str(h.get('snippet', ''))[:140]}" for h in rag_hits]
                parts.append("Trechos RAG relevantes:\n" + "\n".join(hit_lines))
        except Exception:
            pass

    raw_brief = "\n\n".join(parts)
    dlp = redact_secrets(raw_brief)
    clean_brief = dlp.sanitized
    if len(clean_brief) > max_chars:
        clean_brief = clean_brief[: max_chars - 3] + "..."

    brief_tokens = max(1, len(clean_brief) // 4)
    # Estimate tokens saved vs sending full raw project context + uncompacted session history (~1800+ tokens baseline)
    baseline_tokens = max(brief_tokens + 650, len(raw_brief) // 4 + 600)
    saved_tokens = max(0, baseline_tokens - brief_tokens)
    _record_usage_sqlite(
        project_root,
        provider="claude",
        action="compact_brief",
        input_tokens=brief_tokens,
        output_tokens=0,
        tokens_saved=saved_tokens,
        note=f"Context Pack compacto DLP (~{brief_tokens} tok vs ~{baseline_tokens} tok bruto)",
    )

    return {
        "brief": clean_brief,
        "approx_tokens": brief_tokens,
        "tokens_saved_est": saved_tokens,
        "dlp_redactions": dlp.redactions_count,
        "rag_hits_count": len(rag_hits),
    }


def _delegate_to_provider(project_root: Path, provider: str, task: str, model: str | None = None) -> dict[str, Any]:
    cli_bin = os.environ.get("ULTRON_CLI_BIN")
    if not cli_bin:
        candidate = Path(__file__).resolve().parents[3] / "packages" / "cli" / "dist" / "bin.js"
        cli_bin = str(candidate) if candidate.exists() else ""

    if not cli_bin or not Path(cli_bin).exists():
        return {"ok": False, "error": "ULTRON_CLI_BIN não encontrado. Rode `npm run build` no Ultron."}

    cmd = ["node", cli_bin, "run", task, "--provider", provider, "--project", str(project_root)]
    if model:
        cmd.extend(["--model", model])

    try:
        proc = subprocess.run(
            cmd,
            cwd=str(project_root),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=90,
        )
        raw_out = (proc.stdout or "").strip() or (proc.stderr or "").strip()
        dlp = redact_secrets(raw_out)
        clean_out = dlp.sanitized
        if len(clean_out) > 4000:
            clean_out = clean_out[:3997] + "..."
        return {
            "ok": proc.returncode == 0,
            "provider": provider,
            "exit_code": proc.returncode,
            "output": clean_out,
            "dlp_redactions": dlp.redactions_count,
        }
    except subprocess.TimeoutExpired:
        return {"ok": False, "provider": provider, "error": "Timeout (90s) ao delegar subtarefa."}
    except Exception as exc:
        return {"ok": False, "provider": provider, "error": str(exc)}


def _handle_tool_call(store: MemoryStore, name: str, args: dict[str, Any], project_root: Path) -> Any:
    if name == "get_project_context":
        return store.get_project_context(max_items=int(args.get("max_items", 10)))
    if name == "log_decision":
        return store.log_decision(
            title=args["title"],
            rationale=args["rationale"],
            provider=args.get("provider"),
        )
    if name == "upsert_task":
        return store.upsert_task(
            title=args["title"],
            status=args.get("status", "pending"),
            assigned_provider=args.get("assigned_provider"),
            task_id=args.get("task_id"),
        )
    if name == "save_checkpoint":
        return store.save_checkpoint(
            summary=args["summary"],
            provider=args["provider"],
            next_steps=args.get("next_steps"),
            touched_files=args.get("touched_files"),
        )
    if name == "search_memory":
        return store.search_memory(query=args["query"], limit=int(args.get("limit", 8)))
    if name == "prepare_handoff":
        return store.prepare_handoff(
            target_provider=args["target_provider"],
            task=args["task"],
        )
    if name == "index_codebase":
        return store.rag.index_codebase(root_dir=args["root_dir"])
    if name == "search_codebase_rag":
        return store.rag.search(query=args["query"], limit=int(args.get("limit", 6)))
    if name == "create_session":
        return store.create_session(
            title=args.get("title", "Nova Sessão"),
            provider=args.get("provider"),
            model=args.get("model"),
            project_id=args.get("project_id"),
            is_favorite=bool(args.get("is_favorite", False)),
        )
    if name == "create_project":
        return store.create_project(
            name=args["name"],
            color=args.get("color", "#00A6E2"),
            description=args.get("description", ""),
        )
    if name == "list_projects":
        return store.list_projects()
    if name == "update_project":
        return store.update_project(
            project_id=args["project_id"],
            name=args.get("name"),
            color=args.get("color"),
            description=args.get("description"),
        )
    if name == "delete_project":
        return store.delete_project(project_id=args["project_id"])
    if name == "update_session_meta":
        proj_arg = args["project_id"] if "project_id" in args else "__UNCHANGED__"
        return store.update_session_meta(
            session_id=args["session_id"],
            title=args.get("title"),
            is_favorite=args.get("is_favorite"),
            project_id=proj_arg,
        )
    if name == "list_sessions":
        return store.list_sessions(limit=int(args.get("limit", 20)))
    if name == "get_session_context":
        return store.get_session_context(
            session_id=args["session_id"],
            recent_window=int(args.get("recent_window", 6)),
            include_all=bool(args.get("include_all", False)),
        )
    if name == "append_session_message":
        return store.append_session_message(
            session_id=args["session_id"],
            role=args["role"],
            content=args["content"],
            provider=args.get("provider"),
            model=args.get("model"),
        )
    if name == "compact_session":
        return store.compact_session(
            session_id=args["session_id"],
            keep_recent=int(args.get("keep_recent", 6)),
            custom_summary=args.get("custom_summary"),
        )
    if name == "rename_session":
        return store.rename_session(session_id=args["session_id"], title=args["title"])
    if name == "delete_session":
        return store.delete_session(session_id=args["session_id"])
    if name == "search_sessions":
        return store.search_sessions(query=args["query"], limit=int(args.get("limit", 8)))
    if name == "ultron_compact_brief":
        return _build_compact_brief(
            store,
            project_root=project_root,
            task=args.get("task"),
            max_chars=int(args.get("max_chars", 1800)),
        )
    if name == "ultron_recommend_model":
        return _recommend_model(
            project_root=project_root,
            task=args["task"],
            provider=args.get("provider", "claude"),
            large_context=bool(args.get("large_context", False)),
        )
    if name == "ultron_delegate":
        return _delegate_to_provider(
            project_root=project_root,
            provider=args["provider"],
            task=args["task"],
            model=args.get("model"),
        )
    raise ValueError(f"Unknown tool: {name}")


def handle_rpc_message(store: MemoryStore, msg: dict[str, Any], project_root: Path | None = None) -> dict[str, Any] | None:
    method = msg.get("method")
    msg_id = msg.get("id")

    if method == "notifications/initialized":
        return None

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": SERVER_INFO,
            },
        }

    if method == "tools/list":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {"tools": TOOLS},
        }

    if method == "tools/call":
        params = msg.get("params", {})
        tool_name = params.get("name", "")
        arguments = params.get("arguments", {}) or {}
        try:
            resolved_root = project_root or Path(store.db_path).resolve().parent.parent
            data = _handle_tool_call(store, tool_name, arguments, resolved_root)
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False, indent=2)}],
                    "isError": False,
                },
            }
        except Exception as exc:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "content": [{"type": "text", "text": f"Error: {exc}"}],
                    "isError": True,
                },
            }

    if msg_id is not None:
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        }
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description="Ultron Memory & RAG MCP Server")
    parser.add_argument(
        "--db",
        default=os.environ.get("ULTRON_MEMORY_DB", str(Path.cwd() / ".ultron" / "memory.sqlite")),
        help="Path to the SQLite memory database.",
    )
    parser.add_argument(
        "--project-root",
        default=os.environ.get("ULTRON_PROJECT_ROOT", ""),
        help="Project root directory for Meta-Harness telemetry and delegation.",
    )
    args = parser.parse_args()
    store = MemoryStore(args.db)
    project_root = Path(args.project_root).resolve() if args.project_root else Path(args.db).resolve().parent.parent

    try:
        for line in sys.stdin:
            raw = line.strip()
            if not raw:
                continue
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            response = handle_rpc_message(store, msg, project_root)
            if response is not None:
                sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
                sys.stdout.flush()
    finally:
        store.close()


if __name__ == "__main__":
    main()
