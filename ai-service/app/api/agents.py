"""Internal FastAPI endpoints executing Phase 7 LangGraph agent runs and durable checkpoint resumes."""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, status
from pydantic import BaseModel, Field

from app.agents.engine import resume_phase7_agent, run_phase7_agent
from app.agents.graph import run_agent_graph
from app.agents.schemas import ExecuteAgentV2Request, ResumeAgentV2Request
from app.config.settings import get_settings

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/internal/v1/agents", tags=["Agents (Internal)"])


def _verify_secret(x_internal_secret: Optional[str]) -> None:
    settings = get_settings()
    if settings.internal_service_secret and x_internal_secret != settings.internal_service_secret:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid internal service secret")


class ExecuteAgentRequest(BaseModel):
    executionId: str
    organizationId: str
    agentName: str = "NEXUS Agent"
    agentType: str = "supervisor"
    systemPrompt: str = "You are a helpful enterprise AI agent."
    allowedTools: List[str] = Field(default_factory=list)
    goal: str = Field(..., min_length=2, max_length=4000)
    maxSteps: int = Field(default=8, ge=1, le=20)
    docSnippets: List[Dict[str, Any]] = Field(default_factory=list)


class ExecuteAgentV2Body(ExecuteAgentV2Request):
    runSync: bool = False


class ResumeAgentV2Body(ResumeAgentV2Request):
    runSync: bool = True


@router.post("/execute")
async def execute_agent_legacy(
    payload: ExecuteAgentRequest,
    x_internal_secret: Optional[str] = Header(default=None),
):
    """Backward-compatible Phase 5 synchronous agent endpoint."""
    _verify_secret(x_internal_secret)
    result = run_agent_graph(payload.model_dump())
    logger.info(
        "Executed legacy LangGraph agent=%s org=%s exec=%s status=%s steps=%s",
        payload.agentName,
        payload.organizationId,
        payload.executionId,
        result["status"],
        result["steps_used"],
    )
    return {
        "status": result["status"],
        "plan": result["plan"],
        "pendingApproval": result["pending_approval"],
        "finalOutput": result["final_output"],
        "stepsUsed": result["steps_used"],
    }


@router.post("/v2/execute", status_code=status.HTTP_202_ACCEPTED)
async def execute_agent_v2(
    payload: ExecuteAgentV2Body,
    background_tasks: BackgroundTasks,
    x_internal_secret: Optional[str] = Header(default=None),
):
    """Dispatches a stateful Phase 7 LangGraph execution with PostgreSQL checkpointing.

    By default runs asynchronously via FastAPI BackgroundTasks so long-running agent graphs
    never hold HTTP connections open (Celery workers can also call run_phase7_agent directly).
    """
    _verify_secret(x_internal_secret)
    data = payload.model_dump()
    if payload.runSync:
        out = run_phase7_agent(data)
        return {"accepted": True, "mode": "sync", **out}

    background_tasks.add_task(run_phase7_agent, data)
    logger.info(
        "Queued Phase 7 agent execution exec=%s org=%s thread=%s",
        payload.executionId,
        payload.organizationId,
        payload.checkpointThreadId,
    )
    return {
        "accepted": True,
        "mode": "background",
        "executionId": payload.executionId,
        "checkpointThreadId": payload.checkpointThreadId,
        "status": "queued",
    }


@router.post("/v2/resume")
async def resume_agent_v2(
    payload: ResumeAgentV2Body,
    background_tasks: BackgroundTasks,
    x_internal_secret: Optional[str] = Header(default=None),
):
    """Resumes a paused LangGraph execution from its durable PostgreSQL checkpoint via Command(resume=...)."""
    _verify_secret(x_internal_secret)
    data = payload.model_dump()
    if payload.runSync:
        out = resume_phase7_agent(data)
        return {"resumed": True, "mode": "sync", **out}

    background_tasks.add_task(resume_phase7_agent, data)
    return {
        "resumed": True,
        "mode": "background",
        "executionId": payload.executionId,
        "status": "running",
    }
