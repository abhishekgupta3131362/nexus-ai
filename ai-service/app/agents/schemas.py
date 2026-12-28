"""Strongly typed Pydantic schemas for Phase 7 Autonomous AI Agents & LangGraph planning."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

TaskType = Literal["research", "analysis", "execution", "approval", "review"]
TaskStatus = Literal["pending", "running", "completed", "failed", "awaiting_approval", "rejected", "skipped"]
ExecutionStatus = Literal[
    "queued",
    "planning",
    "running",
    "awaiting_approval",
    "completed",
    "rejected",
    "failed",
    "cancelled",
]
ReviewDecisionType = Literal["approve_final", "retrieve_more", "replan"]

MAX_ALLOWED_TASKS = 12


class PlannedTask(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    description: str = Field(..., min_length=2, max_length=600)
    type: TaskType = "research"
    dependencies: List[str] = Field(default_factory=list)
    completion_criteria: str = Field(default="Task output produced and recorded.", max_length=400)
    status: TaskStatus = "pending"
    attempt_count: int = 0
    result_summary: str = ""
    error_message: Optional[str] = None
    duration_ms: Optional[int] = None


class ExecutionPlan(BaseModel):
    interpreted_objective: str = Field(..., min_length=2, max_length=600)
    tasks: List[PlannedTask] = Field(..., min_length=1, max_length=MAX_ALLOWED_TASKS)
    requires_approval: bool = False
    approval_reason: Optional[str] = None
    approval_operation: Optional[str] = None

    @field_validator("tasks")
    @classmethod
    def check_unique_task_ids(cls, tasks: List[PlannedTask]) -> List[PlannedTask]:
        seen: set[str] = set()
        for t in tasks:
            if t.id in seen:
                raise ValueError(f"Duplicate task id: {t.id}")
            seen.add(t.id)
        return tasks

    @model_validator(mode="after")
    def validate_dag_dependencies(self) -> "ExecutionPlan":
        known = {t.id for t in self.tasks}
        # Verify all deps exist
        for t in self.tasks:
            t.dependencies = [d for d in t.dependencies if d in known and d != t.id]

        # Cycle detection via Kahn's algorithm
        indegree: Dict[str, int] = {t.id: len(t.dependencies) for t in self.tasks}
        adj: Dict[str, List[str]] = {t.id: [] for t in self.tasks}
        for t in self.tasks:
            for dep in t.dependencies:
                adj[dep].append(t.id)

        queue = [tid for tid, deg in indegree.items() if deg == 0]
        visited = 0
        while queue:
            cur = queue.pop(0)
            visited += 1
            for nxt in adj[cur]:
                indegree[nxt] -= 1
                if indegree[nxt] == 0:
                    queue.append(nxt)

        if visited != len(self.tasks):
            raise ValueError("Execution plan contains cyclic task dependencies")
        return self


class ReviewOutcome(BaseModel):
    decision: ReviewDecisionType = "approve_final"
    confidence: float = Field(default=0.8, ge=0.0, le=1.0)
    objective_satisfied: bool = True
    evidence_sufficient: bool = True
    issues: List[str] = Field(default_factory=list)
    suggested_query: Optional[str] = None
    rationale: str = ""


class AgentEventPayload(BaseModel):
    eventType: str
    nodeName: str
    message: str
    eventData: Dict[str, Any] = Field(default_factory=dict)


class ExecuteAgentV2Request(BaseModel):
    executionId: str
    organizationId: str
    agentId: str
    userId: str
    conversationId: Optional[str] = None
    checkpointThreadId: str
    agentName: str = "NEXUS Agent"
    agentType: str = "supervisor"
    systemPrompt: str = "You are an autonomous enterprise AI agent."
    allowedTools: List[str] = Field(default_factory=list)
    requireApprovalFor: List[str] = Field(default_factory=lambda: ["external_action", "delete_resource", "high_impact"])
    goal: str = Field(..., min_length=2, max_length=4000)
    maxSteps: int = Field(default=10, ge=1, le=25)
    maxTasks: int = Field(default=8, ge=1, le=MAX_ALLOWED_TASKS)
    timeoutSeconds: int = Field(default=120, ge=10, le=300)
    docSnippets: List[Dict[str, Any]] = Field(default_factory=list)
    useLiveRag: bool = True


class ResumeAgentV2Request(BaseModel):
    executionId: str
    organizationId: str
    checkpointThreadId: str
    decision: Literal["approve", "reject"]
    approverUserId: str
    comment: Optional[str] = None
