from typing import Dict, Literal, Optional

from pydantic import BaseModel


class DependencyStatus(BaseModel):
    status: Literal["up", "down"]
    latencyMs: float
    pgvector: Optional[bool] = None


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded", "error"]
    service: str
    environment: str
    timestamp: str
    dependencies: Dict[str, DependencyStatus]
