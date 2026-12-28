"""Real stateful LangGraph agent execution engine with planning, tool routing, safe AST math, and HITL gates."""

from __future__ import annotations

import ast
import logging
import operator
import re
from typing import Any, Dict, List, Optional, TypedDict

from langgraph.graph import END, StateGraph

from app.config.settings import get_settings

logger = logging.getLogger(__name__)

_SAFE_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.USub: operator.neg,
}


def _safe_calc(expr: str) -> float | None:
    try:
        tree = ast.parse(expr, mode="eval")

        def _eval(node: ast.AST) -> float:
            if isinstance(node, ast.Expression):
                return _eval(node.body)
            if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
                return float(node.value)
            if isinstance(node, ast.BinOp) and type(node.op) in _SAFE_OPS:
                return float(_SAFE_OPS[type(node.op)](_eval(node.left), _eval(node.right)))
            if isinstance(node, ast.UnaryOp) and type(node.op) in _SAFE_OPS:
                return float(_SAFE_OPS[type(node.op)](_eval(node.operand)))
            raise ValueError("Unsupported op")

        return _eval(tree)
    except Exception:
        return None


class AgentStep(TypedDict):
    step: int
    owner: str
    description: str
    status: str  # "completed" | "awaiting_approval"
    summary: str


class NexusGraphState(TypedDict):
    execution_id: str
    organization_id: str
    agent_name: str
    agent_type: str
    system_prompt: str
    allowed_tools: List[str]
    goal: str
    doc_snippets: List[Dict[str, Any]]
    route: str
    plan: List[AgentStep]
    pending_approval: Optional[Dict[str, Any]]
    steps_used: int
    max_steps: int
    status: str
    final_output: str


def _maybe_llm_synthesize(
    goal: str,
    system_prompt: str,
    context_lines: List[str],
    has_docs: bool = False,
) -> str | None:
    """Uses Gemini or OpenAI when a live API key is configured; otherwise returns None."""
    settings = get_settings()
    joined = "\n".join(context_lines)
    if has_docs:
        knowledge_rule = (
            "Relevant organization document sources [1], [2] are provided above. "
            "Prioritize them and cite them inline where used."
        )
    else:
        knowledge_rule = (
            "No matching organization documents were found for this query. "
            "Answer the user's question directly, accurately, and concisely using your general knowledge. "
            "Do NOT refuse to answer just because no organization documents matched."
        )
    prompt_body = (
        f"System Role: {system_prompt}\n\n"
        f"User Request: {goal}\n\n"
        f"Internal Steps & Evidence:\n{joined}\n\n"
        f"{knowledge_rule}"
    )

    if settings.gemini_api_key:
        try:
            from google import genai

            client = genai.Client(api_key=settings.gemini_api_key)
            resp = client.models.generate_content(
                model="gemini-3.5-flash-lite",
                contents=prompt_body,
            )
            return resp.text or None
        except Exception as exc:
            logger.warning("Gemini generation failed: %s", exc)

    if settings.openai_api_key:
        try:
            from openai import OpenAI

            client = OpenAI(api_key=settings.openai_api_key)
            resp = client.chat.completions.create(
                model="gpt-4o-mini",
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": f"Goal: {goal}\n\nEvidence:\n{joined}"},
                ],
                temperature=0.2,
            )
            return resp.choices[0].message.content or None
        except Exception as exc:
            logger.warning("OpenAI generation failed: %s", exc)

    return None


def build_agent_graph():
    def planner_node(state: NexusGraphState) -> Dict[str, Any]:
        goal_lower = state["goal"].lower()
        plan: List[AgentStep] = []

        step_num = 1
        if "document_search" in state["allowed_tools"] or state["doc_snippets"] or state["agent_type"] in ("supervisor", "research", "document"):
            plan.append(
                {
                    "step": step_num,
                    "owner": "research",
                    "description": "Search organization knowledge base for grounded evidence.",
                    "status": "pending",
                    "summary": "",
                }
            )
            step_num += 1

        if any(k in goal_lower for k in ("calc", "sum", "total", "math", "budget", "percent", "+", "*", "/", "-")):
            if re.search(r"\d+\s*[\+\-\*/]\s*\d+", state["goal"]):
                plan.append(
                    {
                        "step": step_num,
                        "owner": "data",
                        "description": "Evaluate numeric expression using safe AST calculator.",
                        "status": "pending",
                        "summary": "",
                    }
                )
                step_num += 1

        if any(k in goal_lower for k in ("email", "send", "mail", "notify", "github", "issue", "calendar", "invite")):
            plan.append(
                {
                    "step": step_num,
                    "owner": "workflow",
                    "description": "External side-effect detected; pause for Human-in-the-Loop approval.",
                    "status": "pending",
                    "summary": "",
                }
            )
            step_num += 1

        if not plan:
            plan.append(
                {
                    "step": 1,
                    "owner": "research",
                    "description": f"Execute {state['agent_type']} analysis for the requested goal.",
                    "status": "pending",
                    "summary": "",
                }
            )

        return {"plan": plan, "steps_used": state["steps_used"] + 1, "status": "running"}

    def supervisor_node(state: NexusGraphState) -> Dict[str, Any]:
        if state["steps_used"] >= state["max_steps"]:
            return {"route": "synthesize"}
        next_step = next((s for s in state["plan"] if s["status"] == "pending"), None)
        if not next_step:
            return {"route": "synthesize"}
        return {"route": next_step["owner"], "steps_used": state["steps_used"] + 1}

    def research_node(state: NexusGraphState) -> Dict[str, Any]:
        snippets = state["doc_snippets"]
        if snippets:
            summary = f"Found {len(snippets)} relevant document passage(s): " + "; ".join(
                f"[{i}] {s['documentTitle']} (p.{s.get('pageNumber', 1)})" for i, s in enumerate(snippets[:3], 1)
            )
        else:
            summary = "No matching uploaded document chunks found in organization; proceeding with goal analysis."

        updated = [
            {**s, "status": "completed", "summary": summary}
            if s["owner"] == "research" and s["status"] == "pending"
            else s
            for s in state["plan"]
        ]
        return {"plan": updated}

    def data_node(state: NexusGraphState) -> Dict[str, Any]:
        match = re.search(r"[\d\.\s\+\-\*/\(\)]{3,}", state["goal"])
        summary = "No valid arithmetic expression detected."
        if match:
            val = _safe_calc(match.group(0).strip())
            if val is not None:
                summary = f"Safe AST Calculator result: {match.group(0).strip()} = {val:g}"

        updated = [
            {**s, "status": "completed", "summary": summary}
            if s["owner"] == "data" and s["status"] == "pending"
            else s
            for s in state["plan"]
        ]
        return {"plan": updated}

    def workflow_hitl_node(state: NexusGraphState) -> Dict[str, Any]:
        goal_lower = state["goal"].lower()
        tool_name = "github_create_issue" if "github" in goal_lower or "issue" in goal_lower else (
            "calendar_create" if "calendar" in goal_lower or "invite" in goal_lower else "email_send"
        )
        updated = [
            {
                **s,
                "status": "awaiting_approval",
                "summary": f"Paused before executing high-risk tool '{tool_name}'. Human approval required.",
            }
            if s["owner"] == "workflow" and s["status"] == "pending"
            else s
            for s in state["plan"]
        ]
        return {
            "plan": updated,
            "status": "awaiting_approval",
            "pending_approval": {
                "tool_name": tool_name,
                "risk_tier": "write_high",
                "reason": "External actions require explicit Human-in-the-Loop approval before dispatch.",
                "args_preview": {"goal": state["goal"][:180]},
            },
        }

    def synthesize_node(state: NexusGraphState) -> Dict[str, Any]:
        evidence = [f"- [{s['owner']}] {s['summary']}" for s in state["plan"]]
        for i, d in enumerate(state["doc_snippets"][:3], 1):
            evidence.append(f"Source [{i}] ({d['documentTitle']}): {d['excerpt']}")

        if state["status"] == "awaiting_approval":
            return {
                "final_output": (
                    f"{state['agent_name']} paused awaiting your approval:\n" + "\n".join(evidence)
                )
            }

        has_docs = len(state["doc_snippets"]) > 0
        llm_text = _maybe_llm_synthesize(state["goal"], state["system_prompt"], evidence, has_docs=has_docs)
        final_output = llm_text or (
            f"{state['agent_name']} completed your goal via LangGraph ({state['steps_used']} steps):\n"
            + "\n".join(evidence)
        )
        return {"status": "completed", "final_output": final_output}

    graph = StateGraph(NexusGraphState)
    graph.add_node("planner", planner_node)
    graph.add_node("supervisor", supervisor_node)
    graph.add_node("research", research_node)
    graph.add_node("data", data_node)
    graph.add_node("workflow", workflow_hitl_node)
    graph.add_node("synthesize", synthesize_node)

    graph.set_entry_point("planner")
    graph.add_edge("planner", "supervisor")
    graph.add_conditional_edges(
        "supervisor",
        lambda st: st["route"],
        {
            "research": "research",
            "data": "data",
            "workflow": "workflow",
            "synthesize": "synthesize",
        },
    )
    graph.add_edge("research", "supervisor")
    graph.add_edge("data", "supervisor")
    graph.add_edge("workflow", "synthesize")
    graph.add_edge("synthesize", END)
    return graph.compile()


_COMPILED_GRAPH = build_agent_graph()


def run_agent_graph(payload: Dict[str, Any]) -> Dict[str, Any]:
    initial_state: NexusGraphState = {
        "execution_id": payload["executionId"],
        "organization_id": payload["organizationId"],
        "agent_name": payload.get("agentName", "NEXUS Agent"),
        "agent_type": payload.get("agentType", "supervisor"),
        "system_prompt": payload.get("systemPrompt", "You are a helpful enterprise AI agent."),
        "allowed_tools": list(payload.get("allowedTools", [])),
        "goal": payload["goal"],
        "doc_snippets": list(payload.get("docSnippets", [])),
        "route": "research",
        "plan": [],
        "pending_approval": None,
        "steps_used": 0,
        "max_steps": int(payload.get("maxSteps", 8)),
        "status": "queued",
        "final_output": "",
    }
    return _COMPILED_GRAPH.invoke(initial_state)
