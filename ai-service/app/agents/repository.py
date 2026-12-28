"""Database persistence helpers for Phase 7 agent tasks, events, approvals, and execution state."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import text

from app.core.database import get_engine

logger = logging.getLogger(__name__)


def is_execution_cancelled(execution_id: str, organization_id: str) -> bool:
    try:
        engine = get_engine()
        with engine.connect() as conn:
            val = conn.execute(
                text(
                    "SELECT cancel_requested FROM agent_executions "
                    "WHERE id = CAST(:eid AS uuid) AND organization_id = CAST(:oid AS uuid)"
                ),
                {"eid": execution_id, "oid": organization_id},
            ).scalar()
            return bool(val)
    except Exception:
        return False


def emit_event(
    execution_id: str,
    organization_id: str,
    event_type: str,
    node_name: str,
    message: str,
    event_data: Optional[Dict[str, Any]] = None,
) -> None:
    """Persists a normalized operational event with sequential ordering."""
    try:
        engine = get_engine()
        with engine.begin() as conn:
            next_seq = (
                conn.execute(
                    text(
                        "SELECT COALESCE(MAX(sequence_number), 0) + 1 FROM agent_execution_events "
                        "WHERE execution_id = CAST(:eid AS uuid)"
                    ),
                    {"eid": execution_id},
                ).scalar()
                or 1
            )
            conn.execute(
                text(
                    """
                    INSERT INTO agent_execution_events (
                        execution_id, organization_id, sequence_number,
                        event_type, node_name, message, event_data
                    ) VALUES (
                        CAST(:eid AS uuid), CAST(:oid AS uuid), :seq,
                        :etype, :node, :msg, CAST(:edata AS jsonb)
                    )
                    """
                ),
                {
                    "eid": execution_id,
                    "oid": organization_id,
                    "seq": int(next_seq),
                    "etype": event_type[:64],
                    "node": node_name[:64],
                    "msg": message[:2000],
                    "edata": json.dumps(event_data or {}, default=str),
                },
            )
    except Exception as exc:
        logger.warning("Failed to persist agent event %s: %s", event_type, exc)


def sync_tasks(execution_id: str, organization_id: str, tasks: List[Dict[str, Any]]) -> Dict[str, str]:
    """Upserts planned tasks and returns {task_key: task_uuid}."""
    mapping: Dict[str, str] = {}
    if not tasks:
        return mapping
    try:
        engine = get_engine()
        now = datetime.now(timezone.utc)
        with engine.begin() as conn:
            for t in tasks:
                task_key = str(t.get("id", "task_1"))[:64]
                result_obj = (
                    {"summary": t.get("result_summary", "")}
                    if t.get("result_summary")
                    else None
                )
                status = str(t.get("status", "pending"))[:32]
                started_at = now if status in ("running", "completed", "failed", "awaiting_approval") else None
                completed_at = now if status in ("completed", "failed", "rejected", "skipped") else None
                tid = conn.execute(
                    text(
                        """
                        INSERT INTO agent_tasks (
                            execution_id, organization_id, task_key, task_description,
                            task_type, dependencies, completion_criteria, status,
                            attempt_count, result, error_message, duration_ms,
                            started_at, completed_at, updated_at
                        ) VALUES (
                            CAST(:eid AS uuid), CAST(:oid AS uuid), :tkey, :desc,
                            :ttype, CAST(:deps AS text[]), :crit, :status,
                            :attempts, CAST(:result AS jsonb), :err, :dur,
                            :started, :completed, :now
                        )
                        ON CONFLICT (execution_id, task_key) DO UPDATE SET
                            status = EXCLUDED.status,
                            attempt_count = EXCLUDED.attempt_count,
                            result = COALESCE(EXCLUDED.result, agent_tasks.result),
                            error_message = EXCLUDED.error_message,
                            duration_ms = COALESCE(EXCLUDED.duration_ms, agent_tasks.duration_ms),
                            started_at = COALESCE(agent_tasks.started_at, EXCLUDED.started_at),
                            completed_at = COALESCE(EXCLUDED.completed_at, agent_tasks.completed_at),
                            updated_at = EXCLUDED.updated_at
                        RETURNING id::text
                        """
                    ),
                    {
                        "eid": execution_id,
                        "oid": organization_id,
                        "tkey": task_key,
                        "desc": str(t.get("description", ""))[:1000],
                        "ttype": str(t.get("type", "research"))[:48],
                        "deps": list(t.get("dependencies", [])),
                        "crit": str(t.get("completion_criteria", ""))[:400],
                        "status": status,
                        "attempts": int(t.get("attempt_count", 0)),
                        "result": json.dumps(result_obj) if result_obj else None,
                        "err": t.get("error_message"),
                        "dur": t.get("duration_ms"),
                        "started": started_at,
                        "completed": completed_at,
                        "now": now,
                    },
                ).scalar()
                if tid:
                    mapping[task_key] = str(tid)
    except Exception as exc:
        logger.warning("Failed to sync agent tasks: %s", exc)
    return mapping


def create_approval_request(
    execution_id: str,
    organization_id: str,
    requested_by: str,
    operation_name: str,
    risk_tier: str,
    reason: str,
    args_preview: Dict[str, Any],
    task_id: Optional[str] = None,
    ttl_hours: int = 24,
) -> Optional[str]:
    try:
        engine = get_engine()
        expires_at = datetime.now(timezone.utc) + timedelta(hours=ttl_hours)
        with engine.begin() as conn:
            # Avoid duplicate pending approvals for same execution
            existing = conn.execute(
                text(
                    """
                    SELECT id::text FROM agent_approvals
                    WHERE execution_id = CAST(:eid AS uuid) AND status = 'PENDING'
                    LIMIT 1
                    """
                ),
                {"eid": execution_id},
            ).scalar()
            if existing:
                return str(existing)

            approval_id = conn.execute(
                text(
                    """
                    INSERT INTO agent_approvals (
                        execution_id, organization_id, task_id, requested_by,
                        operation_name, risk_tier, status, approval_reason,
                        args_preview, expires_at
                    ) VALUES (
                        CAST(:eid AS uuid), CAST(:oid AS uuid),
                        CAST(:tid AS uuid), CAST(:rby AS uuid),
                        :op, :risk, 'PENDING', :reason,
                        CAST(:args AS jsonb), :exp
                    )
                    RETURNING id::text
                    """
                ),
                {
                    "eid": execution_id,
                    "oid": organization_id,
                    "tid": task_id,
                    "rby": requested_by,
                    "op": operation_name[:120],
                    "risk": risk_tier[:32],
                    "reason": reason[:2000],
                    "args": json.dumps(args_preview, default=str),
                    "exp": expires_at,
                },
            ).scalar()
            return str(approval_id) if approval_id else None
    except Exception as exc:
        logger.warning("Failed to create approval request: %s", exc)
        return None


def update_execution_record(
    execution_id: str,
    organization_id: str,
    fields: Dict[str, Any],
) -> None:
    """Safely updates allowed columns on agent_executions scoped by organization_id."""
    try:
        engine = get_engine()
        now = datetime.now(timezone.utc)
        sets: List[str] = ["updated_at = :now"]
        params: Dict[str, Any] = {"eid": execution_id, "oid": organization_id, "now": now}

        simple_cols = [
            "status",
            "current_step",
            "interpreted_objective",
            "final_output",
            "steps_used",
            "retry_count",
            "input_tokens",
            "output_tokens",
            "total_tokens",
            "estimated_cost",
            "duration_ms",
            "model_provider",
            "model_name",
            "error_message",
            "started_at",
            "completed_at",
        ]
        for col in simple_cols:
            if col in fields:
                sets.append(f"{col} = :{col}")
                params[col] = fields[col]

        json_cols = [
            "plan_json",
            "execution_state_json",
            "citations_json",
            "decisions_json",
            "pending_approval_json",
        ]
        for col in json_cols:
            if col in fields:
                if fields[col] is None:
                    sets.append(f"{col} = NULL")
                else:
                    sets.append(f"{col} = CAST(:{col} AS jsonb)")
                    params[col] = json.dumps(fields[col], default=str)

        sql = f"""
            UPDATE agent_executions
            SET {', '.join(sets)}
            WHERE id = CAST(:eid AS uuid) AND organization_id = CAST(:oid AS uuid)
        """
        with engine.begin() as conn:
            conn.execute(text(sql), params)
    except Exception as exc:
        logger.warning("Failed to update agent execution %s: %s", execution_id, exc)
