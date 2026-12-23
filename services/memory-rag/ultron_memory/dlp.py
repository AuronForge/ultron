"""Local DLP Secret Scanner & Redactor for Ultron Memory/RAG."""

from __future__ import annotations

import re
from dataclasses import dataclass

SECRET_RULES: list[tuple[str, re.Pattern[str], str]] = [
    (
        "private_key_block",
        re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"),
        "[REDACTED:PRIVATE_KEY]",
    ),
    (
        "anthropic_api_key",
        re.compile(r"\bsk-ant-[a-zA-Z0-9_-]{20,}\b"),
        "[REDACTED:ANTHROPIC_KEY]",
    ),
    (
        "openai_api_key",
        re.compile(r"\bsk-(?:proj-)?[a-zA-Z0-9_-]{20,}\b"),
        "[REDACTED:OPENAI_KEY]",
    ),
    (
        "google_api_key",
        re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"),
        "[REDACTED:GOOGLE_API_KEY]",
    ),
    (
        "aws_access_key",
        re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
        "[REDACTED:AWS_ACCESS_KEY]",
    ),
    (
        "github_token",
        re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b"),
        "[REDACTED:GITHUB_TOKEN]",
    ),
    (
        "jwt_token",
        re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"),
        "[REDACTED:JWT]",
    ),
    (
        "bearer_token",
        re.compile(r"(Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*", re.IGNORECASE),
        r"\1[REDACTED:BEARER_TOKEN]",
    ),
    (
        "generic_secret_assignment",
        re.compile(
            r"""((?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY|PASSWORD|DB_PASSWORD)\s*[:=]\s*["']?)([^\s"']{8,})(["']?)""",
            re.IGNORECASE,
        ),
        r"\1[REDACTED:SECRET]\3",
    ),
]


@dataclass
class DlpResult:
    sanitized: str
    redactions_count: int
    matched_rules: dict[str, int]


def redact_secrets(text: str) -> DlpResult:
    sanitized = text
    total = 0
    matched: dict[str, int] = {}

    for name, pattern, replacement in SECRET_RULES:
        sanitized, count = pattern.subn(replacement, sanitized)
        if count > 0:
            total += count
            matched[name] = count

    return DlpResult(sanitized=sanitized, redactions_count=total, matched_rules=matched)
