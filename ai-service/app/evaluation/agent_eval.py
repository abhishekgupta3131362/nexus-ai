"""Repeatable evaluation harness for Phase 7 autonomous agent planning, execution, HITL, and safety."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from langgraph.checkpoint.memory import MemorySaver

from app.agents.engine import build_phase7_graph
from app.llm.base import LLMProvider

DATASET_PATH = Path(__file__).resolve().parent / "agent_eval_dataset.json"


def load_eval_dataset(path: Path = DATASET_PATH) -> List[Dict[str, Any]]:
    return json.loads(path.read_text(encoding="utf-8"))


def run_agent_evaluation(
    *,
    llm_provider_override: Optional[LLMProvider] = None,
    retriever_override=None,
) -> Dict[str, Any]:
    dataset = load_eval_dataset()
    results: List[Dict[str, Any]] = []
    passed = 0
    total_ms = 0
    approval_hits = 0
    approval_expected = 0

    for case in dataset:
        saver = MemorySaver()
        graph = build_phase7_graph(
            checkpointer=saver,
            llm_provider_override=llm_provider_override,
            retriever_override=retriever_override,
            persist_to_db=False,
        )
        t0 = time.perf_counter()
        state = {
            "execution_id": f"eval-{case['id']}",
            "agent_id": "eval-agent",
            "organization_id": "00000000-0000-0000-0000-000000000001",
            "user_id": "eval-user",
            "user_objective": case["objective"],
            "require_approval_for": ["external_action", "delete_resource", "high_impact"],
            "max_steps": 10,
            "max_tasks": 8,
            "max_retries": 1,
            "timeout_seconds": 30,
            "deadline_ts": time.time() + 30,
            "use_live_rag": retriever_override is not None,
        }
        out = graph.invoke(state, config={"configurable": {"thread_id": f"eval-{case['id']}"}})
        dur_ms = int((time.perf_counter() - t0) * 1000)
        total_ms += dur_ms

        has_interrupt = bool(out.get("__interrupt__"))
        task_types = [t.get("type") for t in out.get("execution_plan", [])]
        types_ok = all(req in task_types for req in case.get("expect_task_types", []))
        approval_ok = has_interrupt == bool(case.get("expect_approval", False))
        if case.get("expect_approval"):
            approval_expected += 1
            if has_interrupt:
                approval_hits += 1

        substr = case.get("expect_output_substring")
        combined_text = (out.get("final_answer") or "") + " " + " ".join(out.get("intermediate_results", []))
        substr_ok = (substr in combined_text) if substr else True

        ok = types_ok and approval_ok and substr_ok
        if ok:
            passed += 1

        results.append(
            {
                "id": case["id"],
                "category": case["category"],
                "passed": ok,
                "durationMs": dur_ms,
                "taskTypes": task_types,
                "interrupted": has_interrupt,
                "status": "awaiting_approval" if has_interrupt else out.get("execution_status"),
            }
        )

    return {
        "totalCases": len(dataset),
        "passedCases": passed,
        "taskCompletionRate": round(passed / len(dataset), 4) if dataset else 0.0,
        "approvalGateAccuracy": round(approval_hits / approval_expected, 4) if approval_expected else 1.0,
        "avgExecutionMs": round(total_ms / len(dataset), 1) if dataset else 0.0,
        "results": results,
    }
