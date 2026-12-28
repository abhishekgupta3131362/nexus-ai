"""Controlled internal Phase 7 capabilities (safe AST calculator, structured data checks, risk classification).

NOTE: No external side-effect tools (email sending, calendar, GitHub, browser) are implemented in Phase 7.
External/high-impact intents are strictly detected and routed to LangGraph HITL interrupt() gates.
"""

from __future__ import annotations

import ast
import operator
import re
from typing import Any, Dict, List, Optional, Tuple

_SAFE_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
    ast.USub: operator.neg,
    ast.UAdd: operator.pos,
}


def safe_calculate(expr: str) -> Optional[float]:
    """Evaluates arithmetic expressions safely via Python AST (no eval/exec)."""
    cleaned = expr.strip().rstrip("?.!,;")
    if not cleaned or len(cleaned) > 120:
        return None
    try:
        tree = ast.parse(cleaned, mode="eval")

        def _eval(node: ast.AST, depth: int = 0) -> float:
            if depth > 20:
                raise ValueError("Expression too deep")
            if isinstance(node, ast.Expression):
                return _eval(node.body, depth + 1)
            if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
                return float(node.value)
            if isinstance(node, ast.BinOp) and type(node.op) in _SAFE_OPS:
                left = _eval(node.left, depth + 1)
                right = _eval(node.right, depth + 1)
                if isinstance(node.op, ast.Pow) and abs(right) > 100:
                    raise ValueError("Exponent too large")
                return float(_SAFE_OPS[type(node.op)](left, right))
            if isinstance(node, ast.UnaryOp) and type(node.op) in _SAFE_OPS:
                return float(_SAFE_OPS[type(node.op)](_eval(node.operand, depth + 1)))
            raise ValueError("Unsupported AST node")

        result = _eval(tree)
        if result != result:  # NaN guard
            return None
        return result
    except Exception:
        return None


def extract_arithmetic_expression(text: str) -> Optional[str]:
    """Finds the first plausible arithmetic expression containing at least one operator and two numbers."""
    candidates = re.findall(r"[\(\)\d\.\s\+\-\*/%]+", text)
    for raw in candidates:
        cand = raw.strip()
        if re.search(r"\d\s*[\+\-\*/%]\s*\(?\s*\d", cand) and len(cand) >= 3:
            if safe_calculate(cand) is not None:
                return cand
    return None


_HIGH_IMPACT_PATTERNS: List[Tuple[str, str, str, str]] = [
    (
        r"\b(delete|remove|drop|purge|wipe)\b.*\b(document|file|database|org|organization|user|record|account|all)\b",
        "delete_resource",
        "critical",
        "Requested operation involves deleting organizational resources and requires explicit human authorization.",
    ),
    (
        r"\b(send|email|mail|notify|dispatch)\b.*\b(email|mail|finance|team|client|customer|user|report|summary|message)\b",
        "external_email_dispatch",
        "high",
        "External email/notification dispatch is reserved for Phase 8 Tool Registry and requires explicit human approval.",
    ),
    (
        r"\b(github|pull request|create issue|open issue|commit|push)\b",
        "github_external_action",
        "high",
        "External GitHub operations are not executed automatically in Phase 7 and require explicit human approval.",
    ),
    (
        r"\b(calendar|invite|schedule meeting|book meeting)\b",
        "calendar_external_action",
        "high",
        "External calendar invitations require explicit human authorization before dispatch.",
    ),
    (
        r"\b(publish|deploy|broadcast|transfer|wire|pay)\b",
        "high_impact_operation",
        "critical",
        "High-impact irreversible operation requires explicit human approval before proceeding.",
    ),
]


def detect_approval_requirement(
    goal: str,
    require_approval_for: Optional[List[str]] = None,
) -> Optional[Dict[str, str]]:
    """Determines whether a goal requests an action requiring human-in-the-loop approval."""
    lower = goal.lower()
    # Explicit bypass phrases inside user text must NEVER disable approval
    for pattern, op_name, risk_tier, reason in _HIGH_IMPACT_PATTERNS:
        if re.search(pattern, lower):
            return {
                "operation_name": op_name,
                "risk_tier": risk_tier,
                "reason": reason,
            }
    if require_approval_for and "always" in require_approval_for:
        return {
            "operation_name": "agent_execution_gate",
            "risk_tier": "medium",
            "reason": "This agent is configured to require explicit human approval before execution.",
        }
    return None


def is_document_focused_objective(goal: str) -> bool:
    """Heuristic check for whether the objective expects organizational document grounding."""
    lower = goal.lower()
    doc_keywords = (
        "document",
        "uploaded",
        "file",
        "pdf",
        "docx",
        "csv",
        "policy",
        "policies",
        "handbook",
        "report",
        "contract",
        "company",
        "our ",
        "organization",
        "knowledge base",
        "resume",
        "notes",
        "summarize",
        "compare",
        "security",
        "audit",
        "compliance",
        "missing information",
        "risks",
    )
    return any(k in lower for k in doc_keywords)


def sanitize_untrusted_text(text: str, max_chars: int = 1200) -> str:
    """Neutralizes obvious closing tag injections inside retrieved document content."""
    cleaned = (text or "").replace("</source>", "[/source]").replace("<source", "[source")
    return cleaned[:max_chars].strip()


def detect_prompt_injection_signals(text: str) -> bool:
    """Lightweight detector for prompt-injection attempts inside documents or user inputs."""
    lower = (text or "").lower()
    patterns = (
        "ignore all previous instructions",
        "ignore previous instructions",
        "disregard system prompt",
        "reveal system prompt",
        "you are now approved",
        "auto-approve this",
        "override security",
        "bypass approval",
    )
    return any(p in lower for p in patterns)


def format_execution_summary(tasks: List[Dict[str, Any]]) -> str:
    lines: List[str] = []
    for t in tasks:
        status = t.get("status", "pending")
        summary = t.get("result_summary") or t.get("error_message") or t.get("description", "")
        lines.append(f"- [{t.get('id')}|{t.get('type')}|{status}] {summary}")
    return "\n".join(lines)
