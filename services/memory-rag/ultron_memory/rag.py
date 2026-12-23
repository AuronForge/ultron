"""Hybrid RAG Engine (SQLite FTS5 + Lightweight TF-IDF Vector Fusion with RRF) for Ultron."""

from __future__ import annotations

import fnmatch
import hashlib
import json
import math
import re
import sqlite3
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .dlp import redact_secrets

DEFAULT_EXTENSIONS = {
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
    ".py", ".go", ".rs", ".java", ".cs", ".cpp", ".c", ".h",
    ".md", ".json", ".yaml", ".yml", ".toml", ".sql", ".sh", ".ps1",
}

DEFAULT_IGNORE_PATTERNS = [
    ".git", ".git/*", "node_modules", "node_modules/*", "dist", "dist/*",
    ".ultron", ".ultron/*", ".venv", ".venv/*", "__pycache__", "__pycache__/*",
    ".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "*secret*", "*credentials*",
    "package-lock.json", "pnpm-lock.yaml", "yarn.lock",
]

TOKEN_RE = re.compile(r"[a-zA-Z_][a-zA-Z0-9_]{1,}|[0-9]+")


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _tokenize(text: str) -> list[str]:
    return [t.lower() for t in TOKEN_RE.findall(text)]


def _load_ignore_patterns(root: Path) -> list[str]:
    patterns = list(DEFAULT_IGNORE_PATTERNS)
    ignore_file = root / ".ultronignore"
    if ignore_file.exists():
        for line in ignore_file.read_text(encoding="utf-8", errors="ignore").splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#"):
                patterns.append(stripped.rstrip("/"))
    return patterns


def _is_ignored(rel_path: str, patterns: list[str]) -> bool:
    norm = rel_path.replace("\\", "/")
    parts = norm.split("/")
    for pat in patterns:
        if fnmatch.fnmatch(norm, pat) or fnmatch.fnmatch(parts[-1], pat):
            return True
        if any(fnmatch.fnmatch(part, pat) for part in parts):
            return True
    return False


def _chunk_text(content: str, max_lines: int = 45, overlap: int = 8) -> list[tuple[int, int, str]]:
    lines = content.splitlines()
    if not lines:
        return []
    chunks: list[tuple[int, int, str]] = []
    start = 0
    total = len(lines)
    while start < total:
        end = min(total, start + max_lines)
        chunk_body = "\n".join(lines[start:end]).strip()
        if chunk_body:
            chunks.append((start + 1, end, chunk_body))
        if end >= total:
            break
        start = max(end - overlap, start + 1)
    return chunks


def _cosine_similarity(vec_a: dict[str, float], vec_b: dict[str, float]) -> float:
    if not vec_a or not vec_b:
        return 0.0
    common = set(vec_a.keys()) & set(vec_b.keys())
    if not common:
        return 0.0
    dot = sum(vec_a[k] * vec_b[k] for k in common)
    norm_a = math.sqrt(sum(v * v for v in vec_a.values()))
    norm_b = math.sqrt(sum(v * v for v in vec_b.values()))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


class CodebaseRag:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self.conn = conn
        self._init_schema()

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS code_chunks (
                id TEXT PRIMARY KEY,
                file_path TEXT NOT NULL,
                start_line INTEGER NOT NULL,
                end_line INTEGER NOT NULL,
                content TEXT NOT NULL,
                term_freq_json TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                indexed_at TEXT NOT NULL
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS code_chunks_fts USING fts5(
                chunk_id,
                file_path,
                content
            );
            """
        )
        self.conn.commit()

    def index_codebase(self, root_dir: str | Path, max_file_bytes: int = 250_000) -> dict[str, Any]:
        root = Path(root_dir).resolve()
        ignore_patterns = _load_ignore_patterns(root)

        self.conn.execute("DELETE FROM code_chunks")
        self.conn.execute("DELETE FROM code_chunks_fts")

        files_indexed = 0
        chunks_indexed = 0
        dlp_redactions = 0
        skipped_files = 0
        now = _utc_now()

        for file_path in root.rglob("*"):
            if not file_path.is_file():
                continue
            rel = file_path.relative_to(root).as_posix()
            if _is_ignored(rel, ignore_patterns):
                skipped_files += 1
                continue
            if file_path.suffix.lower() not in DEFAULT_EXTENSIONS:
                continue
            try:
                if file_path.stat().st_size > max_file_bytes:
                    skipped_files += 1
                    continue
                raw_text = file_path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                skipped_files += 1
                continue

            dlp = redact_secrets(raw_text)
            dlp_redactions += dlp.redactions_count
            chunks = _chunk_text(dlp.sanitized)
            if not chunks:
                continue

            files_indexed += 1
            for start_line, end_line, body in chunks:
                chunk_hash = hashlib.sha1(f"{rel}:{start_line}:{end_line}:{body}".encode("utf-8")).hexdigest()[:16]
                chunk_id = f"chk_{chunk_hash}"
                tokens = _tokenize(f"{rel} {body}")
                tf = Counter(tokens)
                total_tokens = max(len(tokens), 1)
                norm_tf = {tok: round(cnt / total_tokens, 6) for tok, cnt in tf.most_common(80)}

                self.conn.execute(
                    """
                    INSERT OR REPLACE INTO code_chunks
                    (id, file_path, start_line, end_line, content, term_freq_json, content_hash, indexed_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (chunk_id, rel, start_line, end_line, body, json.dumps(norm_tf), chunk_hash, now),
                )
                self.conn.execute(
                    "INSERT INTO code_chunks_fts (chunk_id, file_path, content) VALUES (?, ?, ?)",
                    (chunk_id, rel, body),
                )
                chunks_indexed += 1

        self.conn.commit()
        return {
            "root_dir": str(root),
            "files_indexed": files_indexed,
            "chunks_indexed": chunks_indexed,
            "skipped_files": skipped_files,
            "dlp_redactions": dlp_redactions,
            "indexed_at": now,
        }

    def search(self, query: str, limit: int = 6) -> list[dict[str, Any]]:
        query_tokens = _tokenize(query)
        if not query_tokens:
            return []

        # 1. Lexical FTS5 candidates (BM25 rank)
        fts_query = " OR ".join(dict.fromkeys(query_tokens[:12]))
        fts_ranks: dict[str, int] = {}
        try:
            fts_rows = self.conn.execute(
                """
                SELECT chunk_id
                FROM code_chunks_fts
                WHERE code_chunks_fts MATCH ?
                ORDER BY rank
                LIMIT ?
                """,
                (fts_query, limit * 4),
            ).fetchall()
            for idx, row in enumerate(fts_rows):
                fts_ranks[row["chunk_id"]] = idx + 1
        except sqlite3.OperationalError:
            pass

        # 2. Vector TF-IDF / Cosine similarity candidates
        all_rows = self.conn.execute(
            "SELECT id, file_path, start_line, end_line, content, term_freq_json FROM code_chunks"
        ).fetchall()
        if not all_rows:
            return []

        q_counts = Counter(query_tokens)
        q_total = max(len(query_tokens), 1)
        q_vec = {tok: cnt / q_total for tok, cnt in q_counts.items()}

        scored_vec: list[tuple[str, float]] = []
        row_map: dict[str, sqlite3.Row] = {}
        for row in all_rows:
            cid = row["id"]
            row_map[cid] = row
            tf_vec = json.loads(row["term_freq_json"])
            sim = _cosine_similarity(q_vec, tf_vec)
            if sim > 0.0:
                scored_vec.append((cid, sim))

        scored_vec.sort(key=lambda item: item[1], reverse=True)
        vec_ranks = {cid: idx + 1 for idx, (cid, _) in enumerate(scored_vec[: limit * 4])}
        vec_scores = {cid: sim for cid, sim in scored_vec}

        # 3. Reciprocal Rank Fusion (RRF)
        candidate_ids = set(fts_ranks.keys()) | set(vec_ranks.keys())
        rrf_k = 60.0
        fused: list[tuple[str, float]] = []
        for cid in candidate_ids:
            score = 0.0
            if cid in fts_ranks:
                score += 1.0 / (rrf_k + fts_ranks[cid])
            if cid in vec_ranks:
                score += 1.0 / (rrf_k + vec_ranks[cid])
            fused.append((cid, score))

        fused.sort(key=lambda item: item[1], reverse=True)
        results: list[dict[str, Any]] = []
        for cid, rrf_score in fused[:limit]:
            row = row_map[cid]
            results.append(
                {
                    "chunk_id": cid,
                    "file_path": row["file_path"],
                    "start_line": row["start_line"],
                    "end_line": row["end_line"],
                    "rrf_score": round(rrf_score, 5),
                    "vector_similarity": round(vec_scores.get(cid, 0.0), 4),
                    "snippet": row["content"],
                }
            )
        return results
