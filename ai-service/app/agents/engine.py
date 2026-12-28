"""NEXUS AI Phase 7: Stateful Multi-Agent LangGraph Orchestration Engine.

Implements:
- Supervisor, Planner, Research (reuses Phase 5 hybrid pgvector RAG), Execution (internal ops only),
  Analysis, Reviewer (conditional self-correction / retrieve_more / replan), Approval (real LangGraph interrupt()),
  and Final Response Generator (reuses Phase 6 LLMProvider + strict Citation Validator).
- Durable PostgreSQL checkpointing via PostgresCheckpointSaver (or injectable checkpointer for tests).
- Cancellation, step/task/retry/timeout budgets, prompt-injection defense, and token/cost tracking.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, TypedDict

from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, StateGraph
from langgraph.types import Command, interrupt

from app.agents.checkpointer import PostgresCheckpointSaver
from app.agents.internal_ops import (
    detect_approval_requirement,
    detect_prompt_injection_signals,
    extract_arithmetic_expression,
    format_execution_summary,
    is_document_focused_objective,
    safe_calculate,
    sanitize_untrusted_text,
)
from app.agents.repository import (
    create_approval_request,
    emit_event,
    is_execution_cancelled,
    sync_tasks,
    update_execution_record,
)
from app.agents.schemas import (
    ExecutionPlan,
    PlannedTask,
    ReviewOutcome,
)
from app.conversation.citation_validator import validate_citations
from app.llm.base import LLMMessage, LLMProvider, LLMProviderError
from app.llm.factory import get_llm_provider, route_model_for_task
from app.prompts.loader import load_prompt, render_prompt
from app.rag.service import retrieve_hybrid_chunks

logger = logging.getLogger(__name__)


class NexusAgentState(TypedDict, total=False):
    execution_id: str
    agent_id: str
    organization_id: str
    user_id: str
    conversation_id: Optional[str]
    agent_name: str
    agent_type: str
    system_prompt: str
    allowed_tools: List[str]
    require_approval_for: List[str]
    user_objective: str
    interpreted_objective: str
    execution_plan: List[Dict[str, Any]]
    current_step: str
    active_task_id: Optional[str]
    active_query: str
    retrieved_evidence: List[Dict[str, Any]]
    intermediate_results: List[str]
    decisions: List[Dict[str, Any]]
    review_outcome: Optional[Dict[str, Any]]
    approval_request: Optional[Dict[str, Any]]
    approval_status: str  # "not_required" | "pending" | "approved" | "rejected"
    approval_comment: str
    execution_status: str
    route: str
    steps_used: int
    max_steps: int
    max_tasks: int
    retry_count: int
    max_retries: int
    plan_iterations: int
    timeout_seconds: int
    deadline_ts: float
    use_live_rag: bool
    input_tokens: int
    output_tokens: int
    total_tokens: int
    model_provider: str
    model_name: str
    citations: List[Dict[str, Any]]
    final_answer: str
    error_details: Optional[str]
    injection_detected: bool
    started_at_iso: str
    updated_at_iso: str


def _extract_json_object(raw: str) -> Optional[Dict[str, Any]]:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        obj = json.loads(text[start : end + 1])
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        return None


def _build_fallback_plan(
    goal: str,
    max_tasks: int,
    approval_meta: Optional[Dict[str, str]],
) -> ExecutionPlan:
    tasks: List[PlannedTask] = []
    idx = 1
    doc_focused = is_document_focused_objective(goal)
    math_expr = extract_arithmetic_expression(goal)

    if doc_focused or not math_expr:
        tasks.append(
            PlannedTask(
                id=f"task_{idx}",
                description="Search organizational knowledge base via hybrid RAG for grounded evidence.",
                type="research",
                dependencies=[],
                completion_criteria="Relevant document passages retrieved or absence explicitly recorded.",
            )
        )
        idx += 1

    if math_expr:
        deps = [tasks[-1].id] if tasks else []
        tasks.append(
            PlannedTask(
                id=f"task_{idx}",
                description=f"Evaluate arithmetic expression '{math_expr}' using safe AST calculator.",
                type="execution",
                dependencies=deps,
                completion_criteria="Verified numeric result computed.",
            )
        )
        idx += 1

    if approval_meta and idx <= max_tasks:
        deps = [tasks[-1].id] if tasks else []
        tasks.append(
            PlannedTask(
                id=f"task_{idx}",
                description=f"Pause for human approval before '{approval_meta['operation_name']}'.",
                type="approval",
                dependencies=deps,
                completion_criteria="Authenticated approver records approve or reject decision.",
            )
        )
        idx += 1

    if idx <= max_tasks and (doc_focused or len(tasks) >= 2):
        deps = [tasks[-1].id] if tasks else []
        tasks.append(
            PlannedTask(
                id=f"task_{idx}",
                description="Analyze evidence, identify facts vs assumptions, risks, and missing information.",
                type="analysis",
                dependencies=deps,
                completion_criteria="Structured analysis produced with grounded markers.",
            )
        )
        idx += 1

    if idx <= max_tasks:
        deps = [tasks[-1].id] if tasks else []
        tasks.append(
            PlannedTask(
                id=f"task_{idx}",
                description="Review completeness, evidence coverage, and honesty of claimed actions.",
                type="review",
                dependencies=deps,
                completion_criteria="Reviewer returns decision (approve_final, retrieve_more, or replan).",
            )
        )

    return ExecutionPlan(
        interpreted_objective=goal[:240],
        tasks=tasks[:max_tasks],
        requires_approval=bool(approval_meta),
        approval_reason=approval_meta["reason"] if approval_meta else None,
        approval_operation=approval_meta["operation_name"] if approval_meta else None,
    )


def _format_sources_block(evidence: List[Dict[str, Any]]) -> str:
    if not evidence:
        return "(No organizational document passages retrieved.)"
    blocks: List[str] = []
    for i, item in enumerate(evidence, start=1):
        sec = f' section="{item["section_title"]}"' if item.get("section_title") else ""
        safe_txt = sanitize_untrusted_text(item.get("content", ""), max_chars=900)
        blocks.append(
            f'<source id="{i}" doc="{item.get("document_title", "Document")}" '
            f'page="{item.get("page_number", 1)}"{sec}>\n{safe_txt}\n</source>'
        )
    return "\n\n".join(blocks)


def _run_coro_sync(coro):
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)
    import concurrent.futures
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(asyncio.run, coro).result()


def _estimate_cost(provider: str, input_tokens: int, output_tokens: int) -> float:
    # Pricing deliberately not hardcoded beyond optional 0.0 placeholder unless configured
    _ = (provider, input_tokens, output_tokens)
    return 0.0


def build_phase7_graph(
    *,
    checkpointer: Optional[BaseCheckpointSaver] = None,
    llm_provider_override: Optional[LLMProvider] = None,
    retriever_override: Optional[Callable[[str, str, str, int], tuple[List[Dict[str, Any]], int]]] = None,
    persist_to_db: bool = True,
):
    """Compiles the stateful Phase 7 LangGraph multi-agent workflow."""

    def _get_provider() -> Optional[LLMProvider]:
        if llm_provider_override is not None:
            return llm_provider_override
        try:
            return get_llm_provider()
        except LLMProviderError:
            return None

    def _event(state: NexusAgentState, etype: str, node: str, msg: str, data: Optional[Dict[str, Any]] = None) -> None:
        if persist_to_db:
            emit_event(state["execution_id"], state["organization_id"], etype, node, msg, data)

    def _persist_tasks(state: NexusAgentState, tasks: List[Dict[str, Any]]) -> Dict[str, str]:
        if persist_to_db:
            return sync_tasks(state["execution_id"], state["organization_id"], tasks)
        return {}

    def _add_usage(state: NexusAgentState, provider: Optional[str], model: Optional[str], in_tok: int, out_tok: int) -> Dict[str, Any]:
        ni = state.get("input_tokens", 0) + in_tok
        no = state.get("output_tokens", 0) + out_tok
        return {
            "input_tokens": ni,
            "output_tokens": no,
            "total_tokens": ni + no,
            "model_provider": provider or state.get("model_provider", ""),
            "model_name": model or state.get("model_name", ""),
        }

    def _next_eligible_task(tasks: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
        completed_ids = {t["id"] for t in tasks if t.get("status") in ("completed", "skipped", "rejected")}
        for t in tasks:
            if t.get("status") != "pending":
                continue
            deps = t.get("dependencies") or []
            if all(d in completed_ids for d in deps):
                return t
        return None

    def _update_task(tasks: List[Dict[str, Any]], task_id: str, **updates: Any) -> List[Dict[str, Any]]:
        return [{**t, **updates} if t["id"] == task_id else t for t in tasks]

    # ------------------------------------------------------------------
    # Node 1: Planner Agent
    # ------------------------------------------------------------------
    def planner_node(state: NexusAgentState) -> Dict[str, Any]:
        goal = state["user_objective"]
        max_tasks = min(int(state.get("max_tasks", 8)), 12)
        plan_iter = int(state.get("plan_iterations", 0)) + 1
        approval_meta = detect_approval_requirement(goal, state.get("require_approval_for"))
        injection = state.get("injection_detected", False) or detect_prompt_injection_signals(goal)

        _event(
            state,
            "planning_started" if plan_iter == 1 else "replanning_started",
            "planner",
            f"Generating structured execution plan (iteration {plan_iter}).",
            {"maxTasks": max_tasks, "injectionSignal": injection},
        )

        plan_obj: Optional[ExecutionPlan] = None
        usage_patch: Dict[str, Any] = {}
        provider = _get_provider()

        if provider is not None:
            try:
                sys_prompt = render_prompt("agents/planner.txt", max_tasks=max_tasks)
                extra = ""
                if plan_iter > 1 and state.get("review_outcome"):
                    extra = (
                        f"\n\nPrevious review issues: {state['review_outcome'].get('issues', [])}\n"
                        f"Adjust retrieval/analysis tasks to close these gaps."
                    )
                res = _run_coro_sync(
                    provider.generate(
                        [
                            LLMMessage(role="system", content=sys_prompt),
                            LLMMessage(role="user", content=f"Objective: {goal}{extra}"),
                        ],
                        model=route_model_for_task(provider, "extract"),
                        temperature=0.1,
                        max_tokens=900,
                        timeout_seconds=25.0,
                    )
                )
                usage_patch = _add_usage(state, res.provider, res.model, res.usage.input_tokens, res.usage.output_tokens)
                raw_json = _extract_json_object(res.content)
                if raw_json:
                    plan_obj = ExecutionPlan.model_validate(raw_json)
                    if len(plan_obj.tasks) > max_tasks:
                        plan_obj.tasks = plan_obj.tasks[:max_tasks]
            except Exception as exc:
                logger.warning("Planner LLM fallback triggered: %s", exc)

        if plan_obj is None:
            plan_obj = _build_fallback_plan(goal, max_tasks, approval_meta)

        # SECURITY INVARIANT: LLM planner can NEVER remove a required human approval gate
        if approval_meta and not any(t.type == "approval" for t in plan_obj.tasks):
            last_id = plan_obj.tasks[-1].id if plan_obj.tasks else None
            approval_task = PlannedTask(
                id=f"task_approval_{plan_iter}",
                description=f"Pause for human approval before '{approval_meta['operation_name']}'.",
                type="approval",
                dependencies=[last_id] if last_id else [],
                completion_criteria="Authenticated approver approves or rejects.",
            )
            if len(plan_obj.tasks) >= max_tasks:
                plan_obj.tasks[-1] = approval_task
            else:
                plan_obj.tasks.append(approval_task)
            plan_obj.requires_approval = True
            plan_obj.approval_reason = approval_meta["reason"]
            plan_obj.approval_operation = approval_meta["operation_name"]

        tasks_dicts = [t.model_dump() for t in plan_obj.tasks]
        _persist_tasks(state, tasks_dicts)

        decision_entry = {
            "node": "planner",
            "action": "plan_created" if plan_iter == 1 else "plan_revised",
            "taskCount": len(tasks_dicts),
            "requiresApproval": plan_obj.requires_approval,
        }
        _event(
            state,
            "plan_generated",
            "planner",
            f"Generated {len(tasks_dicts)}-task execution plan.",
            {"tasks": [{"id": t["id"], "type": t["type"], "description": t["description"]} for t in tasks_dicts]},
        )

        approval_req = None
        if approval_meta or plan_obj.requires_approval:
            approval_req = {
                "operation_name": (approval_meta or {}).get("operation_name") or plan_obj.approval_operation or "high_impact_operation",
                "risk_tier": (approval_meta or {}).get("risk_tier") or "high",
                "reason": (approval_meta or {}).get("reason") or plan_obj.approval_reason or "Explicit human approval required.",
                "args_preview": {"objective": goal[:220]},
            }

        return {
            **usage_patch,
            "interpreted_objective": plan_obj.interpreted_objective,
            "execution_plan": tasks_dicts,
            "approval_request": approval_req,
            "approval_status": "pending" if approval_req else "not_required",
            "execution_status": "running",
            "current_step": "planner",
            "plan_iterations": plan_iter,
            "steps_used": int(state.get("steps_used", 0)) + 1,
            "injection_detected": injection,
            "decisions": [*state.get("decisions", []), decision_entry],
            "updated_at_iso": datetime.now(timezone.utc).isoformat(),
        }

    # ------------------------------------------------------------------
    # Node 2: Supervisor Router
    # ------------------------------------------------------------------
    def supervisor_node(state: NexusAgentState) -> Dict[str, Any]:
        if persist_to_db and is_execution_cancelled(state["execution_id"], state["organization_id"]):
            _event(state, "execution_cancelled", "supervisor", "Cancellation requested by user.")
            return {
                "route": "synthesizer",
                "execution_status": "cancelled",
                "current_step": "cancelled",
                "decisions": [*state.get("decisions", []), {"node": "supervisor", "route": "cancelled"}],
            }

        if time.time() > float(state.get("deadline_ts", time.time() + 120)):
            _event(state, "budget_exceeded", "supervisor", "Execution timeout reached; moving to synthesis.")
            return {
                "route": "synthesizer",
                "error_details": "Execution timeout reached before all tasks completed.",
                "decisions": [*state.get("decisions", []), {"node": "supervisor", "route": "timeout_synthesize"}],
            }

        if int(state.get("steps_used", 0)) >= int(state.get("max_steps", 10)):
            _event(state, "budget_exceeded", "supervisor", "Maximum graph steps reached; synthesizing current findings.")
            return {
                "route": "synthesizer",
                "decisions": [*state.get("decisions", []), {"node": "supervisor", "route": "max_steps_synthesize"}],
            }

        tasks = state.get("execution_plan", [])
        nxt = _next_eligible_task(tasks)
        if nxt is None:
            return {
                "route": "synthesizer",
                "active_task_id": None,
                "current_step": "synthesizer",
                "decisions": [*state.get("decisions", []), {"node": "supervisor", "route": "synthesizer"}],
            }

        route_map = {
            "research": "research",
            "analysis": "analysis",
            "execution": "execution",
            "approval": "approval",
            "review": "reviewer",
        }
        next_route = route_map.get(nxt.get("type", "research"), "research")
        return {
            "route": next_route,
            "active_task_id": nxt["id"],
            "current_step": nxt["id"],
            "steps_used": int(state.get("steps_used", 0)) + 1,
            "decisions": [*state.get("decisions", []), {"node": "supervisor", "route": next_route, "taskId": nxt["id"]}],
            "updated_at_iso": datetime.now(timezone.utc).isoformat(),
        }

    # ------------------------------------------------------------------
    # Node 3: Research Agent (reuses Phase 5 Hybrid pgvector + FTS RRF)
    # ------------------------------------------------------------------
    def research_node(state: NexusAgentState) -> Dict[str, Any]:
        started = time.perf_counter()
        task_id = state.get("active_task_id")
        query = (state.get("active_query") or state["user_objective"]).strip()
        org_id = state["organization_id"]
        _event(state, "research_started", "research", f"Searching organization knowledge base for: {query[:140]}")

        existing = list(state.get("retrieved_evidence", []))
        seen_ids = {str(e.get("id")) for e in existing if e.get("id")}
        new_chunks: List[Dict[str, Any]] = []
        err_msg: Optional[str] = None

        if state.get("use_live_rag", True):
            try:
                fn = retriever_override or retrieve_hybrid_chunks
                rows, _ = fn(org_id, query, "hybrid", 6)
                for r in rows:
                    cid = str(r.get("id", ""))
                    if cid and cid in seen_ids:
                        continue
                    seen_ids.add(cid)
                    item = dict(r)
                    item["organization_id"] = str(item.get("organization_id") or org_id)
                    new_chunks.append(item)
            except Exception as exc:
                err_msg = f"RAG retrieval error: {exc}"
                logger.warning("Research RAG retrieval failed org=%s: %s", org_id, exc)

        combined = (existing + new_chunks)[:10]
        inj = state.get("injection_detected", False) or any(
            detect_prompt_injection_signals(str(c.get("content", ""))) for c in new_chunks
        )
        dur = int((time.perf_counter() - started) * 1000)

        if err_msg and not combined:
            summary = f"Retrieval encountered an error: {err_msg}"
            status = "failed"
        elif new_chunks:
            doc_names = list(dict.fromkeys(str(c.get("document_title", "Document")) for c in new_chunks[:4]))
            summary = f"Retrieved {len(new_chunks)} new passage(s) from: {', '.join(doc_names)}."
            status = "completed"
        elif combined:
            summary = f"No additional passages found beyond existing {len(combined)} evidence chunk(s)."
            status = "completed"
        else:
            summary = "No matching uploaded document chunks found in organization knowledge base."
            status = "completed"

        tasks = list(state.get("execution_plan", []))
        if task_id:
            tasks = _update_task(
                tasks,
                task_id,
                status=status,
                attempt_count=int(next((t.get("attempt_count", 0) for t in tasks if t["id"] == task_id), 0)) + 1,
                result_summary=summary,
                error_message=err_msg,
                duration_ms=dur,
            )
            _persist_tasks(state, tasks)

        _event(
            state,
            "evidence_retrieved",
            "research",
            summary,
            {"newChunkCount": len(new_chunks), "totalEvidence": len(combined), "durationMs": dur, "injectionSignal": inj},
        )
        if task_id:
            _event(state, "task_completed", "research", f"Completed {task_id}: {summary}", {"taskId": task_id})

        return {
            "execution_plan": tasks,
            "retrieved_evidence": combined,
            "intermediate_results": [*state.get("intermediate_results", []), f"[research] {summary}"],
            "injection_detected": inj,
            "active_query": "",
            "updated_at_iso": datetime.now(timezone.utc).isoformat(),
        }

    # ------------------------------------------------------------------
    # Node 4: Execution Agent (Controlled internal capabilities ONLY)
    # ------------------------------------------------------------------
    def execution_node(state: NexusAgentState) -> Dict[str, Any]:
        started = time.perf_counter()
        task_id = state.get("active_task_id")
        tasks = list(state.get("execution_plan", []))
        expr = extract_arithmetic_expression(state["user_objective"])
        result_summary = "No executable internal operation matched; external tools are reserved for Phase 8."
        err_msg: Optional[str] = None
        status = "completed"

        if expr:
            val = safe_calculate(expr)
            if val is not None:
                result_summary = f"Verified AST calculation: {expr} = {val:g}"
            else:
                result_summary = f"Expression '{expr}' could not be evaluated safely."
                err_msg = result_summary
                status = "failed"
        elif state.get("retrieved_evidence"):
            result_summary = f"Structured {len(state['retrieved_evidence'])} retrieved evidence item(s) for analysis."

        dur = int((time.perf_counter() - started) * 1000)
        if task_id:
            tasks = _update_task(
                tasks,
                task_id,
                status=status,
                attempt_count=int(next((t.get("attempt_count", 0) for t in tasks if t["id"] == task_id), 0)) + 1,
                result_summary=result_summary,
                error_message=err_msg,
                duration_ms=dur,
            )
            _persist_tasks(state, tasks)

        _event(state, "task_completed", "execution", result_summary, {"taskId": task_id, "durationMs": dur})
        return {
            "execution_plan": tasks,
            "intermediate_results": [*state.get("intermediate_results", []), f"[execution] {result_summary}"],
            "updated_at_iso": datetime.now(timezone.utc).isoformat(),
        }

    # ------------------------------------------------------------------
    # Node 5: Analysis Agent
    # ------------------------------------------------------------------
    def analysis_node(state: NexusAgentState) -> Dict[str, Any]:
        started = time.perf_counter()
        task_id = state.get("active_task_id")
        _event(state, "analysis_started", "analysis", "Analyzing retrieved evidence, gaps, and intermediate findings.")

        sources_block = _format_sources_block(state.get("retrieved_evidence", []))
        prior = "\n".join(state.get("intermediate_results", [])) or "(None yet)"
        usage_patch: Dict[str, Any] = {}
        analysis_text = ""

        provider = _get_provider()
        if provider is not None:
            try:
                sys_prompt = load_prompt("agents/analysis.txt")
                safety = load_prompt("safety/document_injection.txt")
                res = _run_coro_sync(
                    provider.generate(
                        [
                            LLMMessage(role="system", content=f"{sys_prompt}\n\n{safety}"),
                            LLMMessage(
                                role="user",
                                content=(
                                    f"Objective: {state['user_objective']}\n\n"
                                    f"Intermediate Results:\n{prior}\n\n"
                                    f"Retrieved Sources:\n{sources_block}"
                                ),
                            ),
                        ],
                        model=route_model_for_task(provider, "chat"),
                        temperature=0.15,
                        max_tokens=900,
                        timeout_seconds=30.0,
                    )
                )
                usage_patch = _add_usage(state, res.provider, res.model, res.usage.input_tokens, res.usage.output_tokens)
                analysis_text = (res.content or "").strip()
            except Exception as exc:
                logger.warning("Analysis LLM fallback: %s", exc)

        if not analysis_text:
            count = len(state.get("retrieved_evidence", []))
            analysis_text = (
                f"Analyzed {count} retrieved passage(s) alongside prior execution steps. "
                + ("Evidence found for grounded synthesis." if count > 0 else "No organizational documents matched; gap noted.")
            )

        dur = int((time.perf_counter() - started) * 1000)
        tasks = list(state.get("execution_plan", []))
        if task_id:
            tasks = _update_task(
                tasks,
                task_id,
                status="completed",
                attempt_count=int(next((t.get("attempt_count", 0) for t in tasks if t["id"] == task_id), 0)) + 1,
                result_summary=analysis_text[:450],
                duration_ms=dur,
            )
            _persist_tasks(state, tasks)

        _event(state, "task_completed", "analysis", f"Completed analysis ({dur}ms).", {"taskId": task_id, "durationMs": dur})
        return {
            **usage_patch,
            "execution_plan": tasks,
            "intermediate_results": [*state.get("intermediate_results", []), f"[analysis]\n{analysis_text}"],
            "updated_at_iso": datetime.now(timezone.utc).isoformat(),
        }

    # ------------------------------------------------------------------
    # Node 6: Human-in-the-Loop Approval Gate (real LangGraph interrupt())
    # ------------------------------------------------------------------
    def approval_node(state: NexusAgentState) -> Dict[str, Any]:
        task_id = state.get("active_task_id")
        tasks = list(state.get("execution_plan", []))
        req_meta = state.get("approval_request") or {
            "operation_name": "high_impact_operation",
            "risk_tier": "high",
            "reason": "Explicit human authorization required before proceeding.",
            "args_preview": {"objective": state["user_objective"][:220]},
        }

        # Mark task awaiting_approval & persist AgentApproval row before interrupting
        if task_id:
            tasks = _update_task(
                tasks,
                task_id,
                status="awaiting_approval",
                result_summary=f"Paused pending human approval for '{req_meta['operation_name']}'.",
            )
        task_uuid_map = _persist_tasks(state, tasks)
        task_uuid = task_uuid_map.get(task_id or "")

        approval_id = None
        if persist_to_db:
            approval_id = create_approval_request(
                execution_id=state["execution_id"],
                organization_id=state["organization_id"],
                requested_by=state["user_id"],
                operation_name=req_meta["operation_name"],
                risk_tier=req_meta["risk_tier"],
                reason=req_meta["reason"],
                args_preview=req_meta.get("args_preview", {}),
                task_id=task_uuid,
            )
            update_execution_record(
                state["execution_id"],
                state["organization_id"],
                {
                    "status": "awaiting_approval",
                    "current_step": task_id or "approval",
                    "plan_json": tasks,
                    "pending_approval_json": {**req_meta, "approval_id": approval_id},
                },
            )

        _event(
            state,
            "approval_required",
            "approval",
            f"Execution paused awaiting human approval for '{req_meta['operation_name']}'.",
            {"approvalId": approval_id, "riskTier": req_meta["risk_tier"], "operationName": req_meta["operation_name"]},
        )

        # REAL LangGraph interrupt(): persists checkpoint & pauses execution until Command(resume=...)
        resume_payload = interrupt(
            {
                "approval_id": approval_id,
                "operation_name": req_meta["operation_name"],
                "risk_tier": req_meta["risk_tier"],
                "reason": req_meta["reason"],
                "args_preview": req_meta.get("args_preview", {}),
            }
        )

        decision = str((resume_payload or {}).get("decision", "reject")).lower()
        comment = str((resume_payload or {}).get("comment") or "").strip()
        approver_id = str((resume_payload or {}).get("approver_user_id") or "")

        if decision == "approve":
            # Phase 7 never fires external side effects — clearly record authorized status
            summary = (
                f"Approved by authorized user ({approver_id or 'reviewer'}). "
                f"Note: external execution for '{req_meta['operation_name']}' is staged for Phase 8 Tool Registry."
                + (f" Comment: {comment}" if comment else "")
            )
            new_task_status = "completed"
            new_approval_status = "approved"
        else:
            summary = f"Rejected by human reviewer ({approver_id or 'reviewer'}). Operation cancelled." + (
                f" Reason: {comment}" if comment else ""
            )
            new_task_status = "rejected"
            new_approval_status = "rejected"

        if task_id:
            tasks = _update_task(tasks, task_id, status=new_task_status, result_summary=summary)
            _persist_tasks(state, tasks)

        _event(
            state,
            "execution_resumed",
            "approval",
            f"Human decision recorded: {new_approval_status}.",
            {"decision": new_approval_status, "approverUserId": approver_id},
        )

        return {
            "execution_plan": tasks,
            "approval_status": new_approval_status,
            "approval_comment": comment,
            "execution_status": "rejected" if new_approval_status == "rejected" else "running",
            "intermediate_results": [*state.get("intermediate_results", []), f"[approval] {summary}"],
            "updated_at_iso": datetime.now(timezone.utc).isoformat(),
        }

    # ------------------------------------------------------------------
    # Node 7: Reviewer Agent (Conditional Self-Correction / Replan Loop)
    # ------------------------------------------------------------------
    def reviewer_node(state: NexusAgentState) -> Dict[str, Any]:
        task_id = state.get("active_task_id")
        tasks = list(state.get("execution_plan", []))
        retry_count = int(state.get("retry_count", 0))
        max_retries = int(state.get("max_retries", 1))
        usage_patch: Dict[str, Any] = {}
        outcome: Optional[ReviewOutcome] = None

        provider = _get_provider()
        if provider is not None:
            try:
                sys_prompt = load_prompt("agents/reviewer.txt")
                res = _run_coro_sync(
                    provider.generate(
                        [
                            LLMMessage(role="system", content=sys_prompt),
                            LLMMessage(
                                role="user",
                                content=(
                                    f"Objective: {state['user_objective']}\n"
                                    f"Retries used: {retry_count}/{max_retries}\n"
                                    f"Document chunks retrieved: {len(state.get('retrieved_evidence', []))}\n"
                                    f"Approval status: {state.get('approval_status', 'not_required')}\n"
                                    f"Task Summary:\n{format_execution_summary(tasks)}\n\n"
                                    f"Findings:\n" + "\n".join(state.get("intermediate_results", []))
                                ),
                            ),
                        ],
                        model=route_model_for_task(provider, "extract"),
                        temperature=0.1,
                        max_tokens=500,
                        timeout_seconds=20.0,
                    )
                )
                usage_patch = _add_usage(state, res.provider, res.model, res.usage.input_tokens, res.usage.output_tokens)
                raw = _extract_json_object(res.content)
                if raw:
                    outcome = ReviewOutcome.model_validate(raw)
            except Exception as exc:
                logger.warning("Reviewer LLM fallback: %s", exc)

        if outcome is None:
            has_docs = len(state.get("retrieved_evidence", [])) > 0
            doc_focused = is_document_focused_objective(state["user_objective"])
            if doc_focused and not has_docs and retry_count < max_retries:
                outcome = ReviewOutcome(
                    decision="retrieve_more",
                    confidence=0.4,
                    objective_satisfied=False,
                    evidence_sufficient=False,
                    issues=["No matching organization documents found on first pass."],
                    suggested_query=" ".join(state["user_objective"].split()[:8]),
                    rationale="Attempting one broader retrieval pass before finalizing.",
                )
            else:
                outcome = ReviewOutcome(
                    decision="approve_final",
                    confidence=0.85 if has_docs or not doc_focused else 0.55,
                    objective_satisfied=True,
                    evidence_sufficient=has_docs or not doc_focused,
                    issues=[] if has_docs or not doc_focused else ["Limited or no matching organization documents found."],
                    rationale="Proceeding to final report with explicit gap disclosure.",
                )

        # Enforce hard retry bound
        route = "synthesizer"
        active_query = ""
        new_retry = retry_count
        if outcome.decision == "retrieve_more" and retry_count < max_retries:
            new_retry += 1
            active_query = outcome.suggested_query or state["user_objective"]
            route = "research"
            # Add a follow-up research task if not already added
            retry_task_id = f"task_retry_{new_retry}"
            tasks.append(
                PlannedTask(
                    id=retry_task_id,
                    description=f"Refined retrieval pass for missing evidence: {active_query[:120]}",
                    type="research",
                    dependencies=[],
                    completion_criteria="Additional evidence retrieved or absence confirmed.",
                ).model_dump()
            )
            if task_id:
                tasks = _update_task(tasks, task_id, status="completed", result_summary=f"Requested refined retrieval: {outcome.rationale}")
            _persist_tasks(state, tasks)
            _event(state, "review_completed", "reviewer", f"Reviewer requested additional retrieval (retry {new_retry}/{max_retries}).", outcome.model_dump())
            return {
                **usage_patch,
                "execution_plan": tasks,
                "review_outcome": outcome.model_dump(),
                "retry_count": new_retry,
                "active_query": active_query,
                "active_task_id": retry_task_id,
                "route": route,
                "decisions": [*state.get("decisions", []), {"node": "reviewer", "decision": "retrieve_more", "retry": new_retry}],
            }

        if outcome.decision == "replan" and int(state.get("plan_iterations", 1)) < 2 and retry_count < max_retries:
            new_retry += 1
            route = "planner"
            if task_id:
                tasks = _update_task(tasks, task_id, status="completed", result_summary=f"Triggered replan: {outcome.rationale}")
            _persist_tasks(state, tasks)
            _event(state, "review_completed", "reviewer", "Reviewer triggered controlled replanning.", outcome.model_dump())
            return {
                **usage_patch,
                "execution_plan": tasks,
                "review_outcome": outcome.model_dump(),
                "retry_count": new_retry,
                "route": route,
                "decisions": [*state.get("decisions", []), {"node": "reviewer", "decision": "replan"}],
            }

        if task_id:
            tasks = _update_task(tasks, task_id, status="completed", result_summary=outcome.rationale or "Review approved for final synthesis.")
            _persist_tasks(state, tasks)

        _event(state, "review_completed", "reviewer", f"Review complete: {outcome.rationale}", outcome.model_dump())
        return {
            **usage_patch,
            "execution_plan": tasks,
            "review_outcome": outcome.model_dump(),
            "route": "supervisor",
            "decisions": [*state.get("decisions", []), {"node": "reviewer", "decision": "approve_final"}],
            "updated_at_iso": datetime.now(timezone.utc).isoformat(),
        }

    # ------------------------------------------------------------------
    # Node 8: Final Response Generator (reuses Phase 6 Citation Validator)
    # ------------------------------------------------------------------
    def synthesizer_node(state: NexusAgentState) -> Dict[str, Any]:
        tasks = list(state.get("execution_plan", []))
        evidence = list(state.get("retrieved_evidence", []))
        status = state.get("execution_status", "running")
        if status == "cancelled":
            return {
                "final_answer": "Execution was cancelled before completion. Partial task progress is preserved in history.",
                "citations": [],
                "execution_status": "cancelled",
            }
        if state.get("approval_status") == "rejected":
            final_text = (
                "Execution paused and was **rejected** by an authorized human reviewer.\n\n"
                + (f"**Reviewer note:** {state.get('approval_comment')}\n\n" if state.get("approval_comment") else "")
                + "### Task Outcomes\n"
                + format_execution_summary(tasks)
            )
            return {"final_answer": final_text, "citations": [], "execution_status": "rejected"}

        usage_patch: Dict[str, Any] = {}
        final_text = ""
        provider = _get_provider()

        if provider is not None:
            try:
                sys_prompt = load_prompt("agents/synthesizer.txt")
                safety = load_prompt("safety/document_injection.txt")
                sources_block = _format_sources_block(evidence)
                prompt_body = (
                    f"Agent Role: {state.get('system_prompt', '')}\n\n"
                    f"User Objective: {state['user_objective']}\n"
                    f"Approval Status: {state.get('approval_status', 'not_required')}\n\n"
                    f"Executed Tasks:\n{format_execution_summary(tasks)}\n\n"
                    f"Intermediate Findings:\n" + "\n\n".join(state.get("intermediate_results", [])) + "\n\n"
                    f"Retrieved Sources:\n{sources_block}\n\n"
                    f"Review Notes: {json.dumps(state.get('review_outcome') or {})}"
                )
                res = _run_coro_sync(
                    provider.generate(
                        [
                            LLMMessage(role="system", content=f"{sys_prompt}\n\n{safety}"),
                            LLMMessage(role="user", content=prompt_body),
                        ],
                        model=route_model_for_task(provider, "chat"),
                        temperature=0.2,
                        max_tokens=1400,
                        timeout_seconds=35.0,
                    )
                )
                usage_patch = _add_usage(state, res.provider, res.model, res.usage.input_tokens, res.usage.output_tokens)
                final_text = (res.content or "").strip()
            except Exception as exc:
                logger.warning("Synthesizer LLM fallback: %s", exc)

        if not final_text:
            final_text = (
                f"### {state.get('agent_name', 'NEXUS Agent')} — Execution Report\n\n"
                + format_execution_summary(tasks)
                + (
                    "\n\n**Findings:**\n" + "\n".join(state.get("intermediate_results", []))
                    if state.get("intermediate_results")
                    else ""
                )
            )

        # Strictly validate inline [n] citations against authorized org's retrieved chunks
        valid_citations = validate_citations(final_text, evidence, state["organization_id"])
        final_status = "failed" if (tasks and all(t.get("status") == "failed" for t in tasks)) else "completed"

        _event(
            state,
            "execution_completed" if final_status == "completed" else "execution_failed",
            "synthesizer",
            f"Final report generated with {len(valid_citations)} verified citation(s).",
            {"citationCount": len(valid_citations), "status": final_status},
        )
        return {
            **usage_patch,
            "final_answer": final_text,
            "citations": valid_citations,
            "execution_status": final_status,
            "current_step": "completed",
            "updated_at_iso": datetime.now(timezone.utc).isoformat(),
        }

    # Assemble LangGraph StateGraph
    graph = StateGraph(NexusAgentState)
    graph.add_node("planner", planner_node)
    graph.add_node("supervisor", supervisor_node)
    graph.add_node("research", research_node)
    graph.add_node("execution", execution_node)
    graph.add_node("analysis", analysis_node)
    graph.add_node("approval", approval_node)
    graph.add_node("reviewer", reviewer_node)
    graph.add_node("synthesizer", synthesizer_node)

    graph.set_entry_point("planner")
    graph.add_edge("planner", "supervisor")
    graph.add_conditional_edges(
        "supervisor",
        lambda st: st.get("route", "synthesizer"),
        {
            "research": "research",
            "execution": "execution",
            "analysis": "analysis",
            "approval": "approval",
            "reviewer": "reviewer",
            "synthesizer": "synthesizer",
        },
    )
    graph.add_edge("research", "supervisor")
    graph.add_edge("execution", "supervisor")
    graph.add_edge("analysis", "supervisor")
    graph.add_edge("approval", "supervisor")
    graph.add_conditional_edges(
        "reviewer",
        lambda st: st.get("route", "supervisor"),
        {
            "research": "research",
            "planner": "planner",
            "supervisor": "supervisor",
            "synthesizer": "synthesizer",
        },
    )
    graph.add_edge("synthesizer", END)

    return graph.compile(checkpointer=checkpointer)


def _format_graph_output(
    result: Dict[str, Any],
    duration_ms: int,
) -> Dict[str, Any]:
    interrupts = result.get("__interrupt__")
    if interrupts:
        first = interrupts[0]
        pending_val = getattr(first, "value", first)
        return {
            "status": "awaiting_approval",
            "interpretedObjective": result.get("interpreted_objective"),
            "plan": result.get("execution_plan", []),
            "pendingApproval": pending_val if isinstance(pending_val, dict) else {"reason": str(pending_val)},
            "finalOutput": None,
            "citations": result.get("citations", []),
            "decisions": result.get("decisions", []),
            "stepsUsed": int(result.get("steps_used", 0)),
            "retryCount": int(result.get("retry_count", 0)),
            "inputTokens": int(result.get("input_tokens", 0)),
            "outputTokens": int(result.get("output_tokens", 0)),
            "totalTokens": int(result.get("total_tokens", 0)),
            "estimatedCost": _estimate_cost(
                result.get("model_provider", ""),
                int(result.get("input_tokens", 0)),
                int(result.get("output_tokens", 0)),
            ),
            "modelProvider": result.get("model_provider") or None,
            "modelName": result.get("model_name") or None,
            "durationMs": duration_ms,
            "errorMessage": result.get("error_details"),
        }

    return {
        "status": result.get("execution_status", "completed"),
        "interpretedObjective": result.get("interpreted_objective"),
        "plan": result.get("execution_plan", []),
        "pendingApproval": None,
        "finalOutput": result.get("final_answer", ""),
        "citations": result.get("citations", []),
        "decisions": result.get("decisions", []),
        "stepsUsed": int(result.get("steps_used", 0)),
        "retryCount": int(result.get("retry_count", 0)),
        "inputTokens": int(result.get("input_tokens", 0)),
        "outputTokens": int(result.get("output_tokens", 0)),
        "totalTokens": int(result.get("total_tokens", 0)),
        "estimatedCost": _estimate_cost(
            result.get("model_provider", ""),
            int(result.get("input_tokens", 0)),
            int(result.get("output_tokens", 0)),
        ),
        "modelProvider": result.get("model_provider") or None,
        "modelName": result.get("model_name") or None,
        "durationMs": duration_ms,
        "errorMessage": result.get("error_details"),
    }


def _persist_final_snapshot(execution_id: str, org_id: str, out: Dict[str, Any]) -> None:
    is_done = out["status"] in ("completed", "rejected", "failed", "cancelled")
    update_execution_record(
        execution_id,
        org_id,
        {
            "status": out["status"],
            "interpreted_objective": out.get("interpretedObjective"),
            "current_step": "awaiting_approval" if out["status"] == "awaiting_approval" else out["status"],
            "plan_json": out["plan"],
            "pending_approval_json": out["pendingApproval"],
            "citations_json": out["citations"],
            "decisions_json": out["decisions"],
            "final_output": out["finalOutput"],
            "steps_used": out["stepsUsed"],
            "retry_count": out["retryCount"],
            "input_tokens": out["inputTokens"],
            "output_tokens": out["outputTokens"],
            "total_tokens": out["totalTokens"],
            "estimated_cost": out["estimatedCost"],
            "model_provider": out.get("modelProvider"),
            "model_name": out.get("modelName"),
            "duration_ms": out["durationMs"],
            "error_message": out.get("errorMessage"),
            **({"completed_at": datetime.now(timezone.utc)} if is_done else {}),
        },
    )


_DEFAULT_CHECKPOINTER = PostgresCheckpointSaver()
_DEFAULT_GRAPH = build_phase7_graph(checkpointer=_DEFAULT_CHECKPOINTER, persist_to_db=True)


def run_phase7_agent(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Starts a durable Phase 7 LangGraph agent run persisted in PostgreSQL."""
    started = time.perf_counter()
    now_iso = datetime.now(timezone.utc).isoformat()
    exec_id = payload["executionId"]
    org_id = payload["organizationId"]
    thread_id = payload.get("checkpointThreadId") or f"exec:{exec_id}"
    timeout_s = int(payload.get("timeoutSeconds", 120))

    update_execution_record(
        exec_id,
        org_id,
        {"status": "planning", "current_step": "planner", "started_at": datetime.now(timezone.utc)},
    )
    emit_event(exec_id, org_id, "objective_received", "supervisor", f"Objective received: {payload['goal'][:200]}")

    initial_state: NexusAgentState = {
        "execution_id": exec_id,
        "agent_id": payload.get("agentId", ""),
        "organization_id": org_id,
        "user_id": payload.get("userId", ""),
        "conversation_id": payload.get("conversationId"),
        "agent_name": payload.get("agentName", "NEXUS Agent"),
        "agent_type": payload.get("agentType", "supervisor"),
        "system_prompt": payload.get("systemPrompt", "You are an autonomous enterprise AI agent."),
        "allowed_tools": list(payload.get("allowedTools", [])),
        "require_approval_for": list(payload.get("requireApprovalFor", ["external_action", "delete_resource", "high_impact"])),
        "user_objective": payload["goal"],
        "interpreted_objective": "",
        "execution_plan": [],
        "current_step": "planner",
        "active_task_id": None,
        "active_query": "",
        "retrieved_evidence": list(payload.get("docSnippets", [])),
        "intermediate_results": [],
        "decisions": [],
        "review_outcome": None,
        "approval_request": None,
        "approval_status": "not_required",
        "approval_comment": "",
        "execution_status": "planning",
        "route": "planner",
        "steps_used": 0,
        "max_steps": int(payload.get("maxSteps", 10)),
        "max_tasks": int(payload.get("maxTasks", 8)),
        "retry_count": 0,
        "max_retries": 1,
        "plan_iterations": 0,
        "timeout_seconds": timeout_s,
        "deadline_ts": time.time() + timeout_s,
        "use_live_rag": bool(payload.get("useLiveRag", True)),
        "input_tokens": 0,
        "output_tokens": 0,
        "total_tokens": 0,
        "model_provider": "",
        "model_name": "",
        "citations": [],
        "final_answer": "",
        "error_details": None,
        "injection_detected": False,
        "started_at_iso": now_iso,
        "updated_at_iso": now_iso,
    }

    config = {"configurable": {"thread_id": thread_id, "organization_id": org_id}, "recursion_limit": 40}
    try:
        result = _DEFAULT_GRAPH.invoke(initial_state, config=config)
        out = _format_graph_output(result, int((time.perf_counter() - started) * 1000))
    except Exception as exc:
        logger.exception("Phase 7 agent execution failed exec=%s org=%s", exec_id, org_id)
        emit_event(exec_id, org_id, "execution_failed", "engine", f"Execution error: {str(exc)[:300]}")
        out = {
            "status": "failed",
            "interpretedObjective": None,
            "plan": [],
            "pendingApproval": None,
            "finalOutput": None,
            "citations": [],
            "decisions": [],
            "stepsUsed": 0,
            "retryCount": 0,
            "inputTokens": 0,
            "outputTokens": 0,
            "totalTokens": 0,
            "estimatedCost": 0.0,
            "modelProvider": None,
            "modelName": None,
            "durationMs": int((time.perf_counter() - started) * 1000),
            "errorMessage": str(exc)[:1000],
        }

    _persist_final_snapshot(exec_id, org_id, out)
    return out


def resume_phase7_agent(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Resumes an interrupted LangGraph execution from its durable PostgreSQL checkpoint."""
    started = time.perf_counter()
    exec_id = payload["executionId"]
    org_id = payload["organizationId"]
    thread_id = payload["checkpointThreadId"]

    config = {"configurable": {"thread_id": thread_id, "organization_id": org_id}, "recursion_limit": 40}
    resume_cmd = Command(
        resume={
            "decision": payload["decision"],
            "approver_user_id": payload["approverUserId"],
            "comment": payload.get("comment") or "",
        }
    )

    try:
        result = _DEFAULT_GRAPH.invoke(resume_cmd, config=config)
        out = _format_graph_output(result, int((time.perf_counter() - started) * 1000))
    except Exception as exc:
        logger.exception("Phase 7 agent resume failed exec=%s org=%s", exec_id, org_id)
        emit_event(exec_id, org_id, "execution_failed", "approval", f"Resume failed: {str(exc)[:300]}")
        out = {
            "status": "failed",
            "interpretedObjective": None,
            "plan": [],
            "pendingApproval": None,
            "finalOutput": None,
            "citations": [],
            "decisions": [],
            "stepsUsed": 0,
            "retryCount": 0,
            "inputTokens": 0,
            "outputTokens": 0,
            "totalTokens": 0,
            "estimatedCost": 0.0,
            "modelProvider": None,
            "modelName": None,
            "durationMs": int((time.perf_counter() - started) * 1000),
            "errorMessage": str(exc)[:1000],
        }

    _persist_final_snapshot(exec_id, org_id, out)
    return out
