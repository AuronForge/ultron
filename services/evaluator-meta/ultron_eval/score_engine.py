"""Validation & Score Engine (3-level Quality Gate) — Phase 2/3 contract."""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class ScoreResult:
    total: float
    level1_deterministic: float
    level2_consistency: float
    level3_judge: float | None
    decision: str  # "approve" | "refine" | "escalate"
    diagnostics: list[str] = field(default_factory=list)


def compute_composite_score(
    level1: float,
    level2: float,
    level3: float | None = None,
    min_approval: float = 80.0,
    min_refine: float = 50.0,
    diagnostics: list[str] | None = None,
) -> ScoreResult:
    """Compute weighted Ultron Validation Score (0-100)."""
    if level3 is None:
        total = round(level1 * 0.67 + level2 * 0.33, 2)
    else:
        total = round(level1 * 0.50 + level2 * 0.25 + level3 * 0.25, 2)

    # Hard quality gate: deterministic failure caps approval
    if level1 < 50.0:
        decision = "escalate" if total < min_refine else "refine"
    elif total >= min_approval:
        decision = "approve"
    elif total >= min_refine:
        decision = "refine"
    else:
        decision = "escalate"

    return ScoreResult(
        total=total,
        level1_deterministic=level1,
        level2_consistency=level2,
        level3_judge=level3,
        decision=decision,
        diagnostics=diagnostics or [],
    )
