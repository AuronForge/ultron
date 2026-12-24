"""Zero-dependency MCP (JSON-RPC 2.0 over stdio) Server for Ultron Memory & RAG."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

from .store import MemoryStore

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "ultron-memory-rag", "version": "0.1.0"}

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
]


def _handle_tool_call(store: MemoryStore, name: str, args: dict[str, Any]) -> Any:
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
    raise ValueError(f"Unknown tool: {name}")


def handle_rpc_message(store: MemoryStore, msg: dict[str, Any]) -> dict[str, Any] | None:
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
            data = _handle_tool_call(store, tool_name, arguments)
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
    args = parser.parse_args()
    store = MemoryStore(args.db)

    try:
        for line in sys.stdin:
            raw = line.strip()
            if not raw:
                continue
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            response = handle_rpc_message(store, msg)
            if response is not None:
                sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
                sys.stdout.flush()
    finally:
        store.close()


if __name__ == "__main__":
    main()
