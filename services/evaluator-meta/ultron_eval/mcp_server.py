"""Zero-dependency MCP (JSON-RPC 2.0 over stdio) Server for Ultron Meta-Harness & Quality Gate."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from .calibrator import compute_router_calibration
from .evaluator import get_telemetry_summary, run_evaluation_payload
from .usage_ledger import get_usage_summary, record_usage_event

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "ultron-meta-harness", "version": "0.2.0"}

BASE_SCORES: dict[str, dict[str, float]] = {
    "claude": {
        "architecture": 95,
        "refactoring": 95,
        "implementation": 94,
        "debugging": 93,
        "testing": 88,
        "code-review": 94,
        "documentation": 89,
        "large-context": 84,
        "fast-simple": 89,
        "general": 90,
    },
    "codex": {
        "architecture": 91,
        "refactoring": 90,
        "implementation": 92,
        "debugging": 92,
        "testing": 94,
        "code-review": 91,
        "documentation": 86,
        "large-context": 82,
        "fast-simple": 87,
        "general": 89,
    },
    "gemini": {
        "architecture": 89,
        "refactoring": 88,
        "implementation": 88,
        "debugging": 87,
        "testing": 87,
        "code-review": 89,
        "documentation": 94,
        "large-context": 97,
        "fast-simple": 94,
        "general": 88,
    },
}

TOOLS = [
    {
        "name": "ultron_route",
        "description": "Use Ultron Meta-Harness (learned telemetry boosts + task classification) to recommend the best AI provider, fallbacks, and most cost-effective Claude model tier (haiku/sonnet/opus) to save tokens.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "description": "Description of the task to route."},
                "large_context": {"type": "boolean", "default": False},
                "exclude_providers": {
                    "type": "array",
                    "items": {"type": "string", "enum": ["claude", "codex", "gemini"]},
                },
            },
            "required": ["task"],
        },
    },
    {
        "name": "ultron_evaluate",
        "description": "Run Ultron Quality Gate (Level 1 deterministic checks/build/tests/scope + Level 2 memory consistency) returning a 0-100 score and recording telemetry for Meta-Harness calibration.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task": {"type": "string"},
                "response_text": {"type": "string"},
                "provider": {"type": "string", "enum": ["claude", "codex", "gemini"], "default": "claude"},
                "category": {"type": "string", "default": "general"},
                "check_commands": {"type": "array", "items": {"type": "string"}},
                "allowed_scope": {"type": "array", "items": {"type": "string"}},
                "record_telemetry": {"type": "boolean", "default": True},
            },
            "required": ["task", "response_text"],
        },
    },
    {
        "name": "ultron_telemetry",
        "description": "Inspect Ultron Meta-Harness telemetry history: total runs, average Quality Gate scores per provider, and recent events.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "default": 10},
            },
        },
    },
    {
        "name": "ultron_calibrate",
        "description": "Compute learned Meta-Harness per-category provider boosts (-10..+10) from historical Quality Gate telemetry.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "baseline_score": {"type": "number", "default": 80.0},
                "min_samples": {"type": "integer", "default": 1},
            },
        },
    },
    {
        "name": "ultron_delegate",
        "description": "Delegate an isolated subtask to another configured AI provider (codex, gemini, or claude) via Ultron CLI and return a concise result to save Claude context & quota.",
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
    {
        "name": "ultron_usage_report",
        "description": "Return estimated token usage, token savings (via compact_brief, Haiku routing, and delegation), and active Quota Guard alerts across Claude, Codex, and Gemini.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "default": 15},
            },
        },
    },
]


def classify_task(task: str, large_context: bool = False) -> str:
    if large_context:
        return "large-context"
    text = task.lower()
    if re.search(r"reposit[oó]rio inteiro|logs? grandes?|muitos arquivos|large context|codebase|monorepo", text):
        return "large-context"
    if re.search(r"arquitetura|design|sistema|rfc|planejar|blueprint|escalabilidade", text):
        return "architecture"
    if re.search(r"review|revis[aã]o|auditar|seguran[cç]a|security|\bpr\b", text):
        return "code-review"
    if re.search(r"refator|migra[cç][aã]o|reestrutur|otimiz", text):
        return "refactoring"
    if re.search(r"bug|erro|corrigir|fix|crash|stack ?trace|debug|falha", text):
        return "debugging"
    if re.search(r"teste|test|unit[aá]rio|integra[cç][aã]o|e2e|coverage|cobertura", text):
        return "testing"
    if re.search(r"typo|lint|format|renomear|mensagem|texto|commit", text):
        return "fast-simple"
    if re.search(r"doc|readme|explicar|resumir|guia|tutorial", text):
        return "documentation"
    if re.search(r"implement|criar|construir|endpoint|feature|componente|api", text):
        return "implementation"
    return "general"


def route_task(
    project_root: Path,
    task: str,
    large_context: bool = False,
    exclude_providers: list[str] | None = None,
) -> dict[str, Any]:
    category = classify_task(task, large_context=large_context)
    telemetry_db = project_root / ".ultron" / "telemetry.sqlite"
    calibration = compute_router_calibration(telemetry_db)
    cat_boosts = calibration.get("boosts_by_category", {}).get(category, {})
    excluded = set(exclude_providers or [])

    ranking = []
    for provider, weights in BASE_SCORES.items():
        if provider in excluded:
            continue
        base = weights.get(category, 88.0)
        boost = float(cat_boosts.get(provider, 0.0))
        final_score = round(min(100.0, max(0.0, base + boost)), 2)
        ranking.append(
            {
                "provider": provider,
                "score": final_score,
                "base_score": base,
                "meta_harness_boost": boost,
            }
        )
    ranking.sort(key=lambda r: r["score"], reverse=True)

    if category in ("fast-simple", "documentation"):
        claude_tier = "haiku"
        savings_hint = "~70-80% economia de tokens vs Sonnet/Opus"
    elif category in ("architecture", "refactoring", "code-review"):
        claude_tier = "opus"
        savings_hint = "Raciocínio profundo reservado para arquitetura/refatoração/revisão crítica"
    else:
        claude_tier = "sonnet"
        savings_hint = "Equilíbrio ideal entre custo de tokens e qualidade de código"

    primary = ranking[0] if ranking else {"provider": "claude", "score": 90.0, "meta_harness_boost": 0.0}
    return {
        "category": category,
        "recommended_provider": primary["provider"],
        "fallbacks": [r["provider"] for r in ranking[1:]],
        "ranking": ranking,
        "recommended_claude_model": claude_tier,
        "token_savings_hint": savings_hint,
        "applied_boosts": cat_boosts,
    }


def delegate_subtask(project_root: Path, provider: str, task: str, model: str | None = None) -> dict[str, Any]:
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
        out = (proc.stdout or "").strip() or (proc.stderr or "").strip()
        if len(out) > 4000:
            out = out[:3997] + "..."
        try:
            in_tok = max(20, len(task) // 4)
            out_tok = max(20, len(out) // 4)
            record_usage_event(
                project_root / ".ultron" / "telemetry.sqlite",
                provider=provider,
                action="delegate",
                model=model or "",
                input_tokens_est=in_tok,
                output_tokens_est=out_tok,
                tokens_saved_est=in_tok + out_tok,
                note=f"Subtarefa delegada para {provider}",
            )
        except Exception:
            pass
        return {
            "ok": proc.returncode == 0,
            "provider": provider,
            "exit_code": proc.returncode,
            "output": out,
        }
    except subprocess.TimeoutExpired:
        return {"ok": False, "provider": provider, "error": "Timeout (90s) ao delegar subtarefa."}
    except Exception as exc:
        return {"ok": False, "provider": provider, "error": str(exc)}


def _handle_tool_call(project_root: Path, name: str, args: dict[str, Any]) -> Any:
    telemetry_db = project_root / ".ultron" / "telemetry.sqlite"
    if name == "ultron_route":
        return route_task(
            project_root=project_root,
            task=str(args["task"]),
            large_context=bool(args.get("large_context", False)),
            exclude_providers=args.get("exclude_providers"),
        )
    if name == "ultron_evaluate":
        payload = {
            "project_root": str(project_root),
            "task": args["task"],
            "response_text": args["response_text"],
            "provider": args.get("provider", "claude"),
            "category": args.get("category") or classify_task(str(args["task"])),
            "check_commands": args.get("check_commands") or [],
            "allowed_scope": args.get("allowed_scope") or [],
            "record_telemetry": bool(args.get("record_telemetry", True)),
        }
        return run_evaluation_payload(payload)
    if name == "ultron_telemetry":
        return get_telemetry_summary(telemetry_db, limit=int(args.get("limit", 10)))
    if name == "ultron_calibrate":
        return compute_router_calibration(
            telemetry_db,
            baseline_score=float(args.get("baseline_score", 80.0)),
            min_samples=int(args.get("min_samples", 1)),
        )
    if name == "ultron_delegate":
        return delegate_subtask(
            project_root=project_root,
            provider=str(args["provider"]),
            task=str(args["task"]),
            model=args.get("model"),
        )
    if name == "ultron_usage_report":
        return get_usage_summary(telemetry_db, limit=int(args.get("limit", 15)))
    raise ValueError(f"Unknown tool: {name}")


def handle_rpc_message(project_root: Path, msg: dict[str, Any]) -> dict[str, Any] | None:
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
            data = _handle_tool_call(project_root, tool_name, arguments)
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
    parser = argparse.ArgumentParser(description="Ultron Meta-Harness & Quality Gate MCP Server")
    parser.add_argument(
        "--project-root",
        default=os.environ.get("ULTRON_PROJECT_ROOT", str(Path.cwd())),
        help="Project root directory containing .ultron/telemetry.sqlite and .ultron/memory.sqlite.",
    )
    args = parser.parse_args()
    project_root = Path(args.project_root).resolve()

    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            continue
        response = handle_rpc_message(project_root, msg)
        if response is not None:
            sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
