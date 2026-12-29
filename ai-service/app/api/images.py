"""Internal FastAPI routes for multi-provider AI image generation."""

from __future__ import annotations

import logging
from typing import Literal, Optional

from fastapi import APIRouter, Header, HTTPException, status
from pydantic import BaseModel, Field

from app.config.settings import get_settings
from app.services.image_gen import (
    ImageGenerationError,
    generate_image,
    list_image_providers,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/internal/v1/images", tags=["Image Generation (Internal)"])


class ImageGenerateRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=1500)
    aspectRatio: Literal["1:1", "16:9", "9:16", "4:3", "3:4"] = "1:1"
    provider: Optional[
        Literal[
            "auto",
            "wikimedia",
            "nvidia_kontext",
            "nvidia_sd35",
            "zhipu",
            "aihorde",
            "replicate",
            "cloudflare",
            "openrouter",
            "openai",
            "gemini",
            "huggingface",
            "pollinations",
        ]
    ] = "auto"
    model: Optional[str] = Field(default=None, max_length=120)
    imageDataUrl: Optional[str] = Field(default=None, max_length=12_000_000)
    organizationId: Optional[str] = None
    requestId: Optional[str] = None


def _check_secret(x_internal_secret: Optional[str]) -> None:
    settings = get_settings()
    if settings.internal_service_secret and x_internal_secret != settings.internal_service_secret:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid internal service secret")


@router.get("/providers")
async def get_image_providers(
    x_internal_secret: Optional[str] = Header(default=None),
):
    _check_secret(x_internal_secret)
    return {"data": list_image_providers()}


@router.post("/generate")
async def generate_image_endpoint(
    payload: ImageGenerateRequest,
    x_internal_secret: Optional[str] = Header(default=None),
):
    _check_secret(x_internal_secret)
    try:
        result = await generate_image(
            prompt=payload.prompt,
            aspect_ratio=payload.aspectRatio,
            preferred_provider=payload.provider,
            requested_model=payload.model,
            image_data_url=payload.imageDataUrl,
        )
    except ImageGenerationError as exc:
        logger.warning(
            "Image generation failed req=%s org=%s provider=%s err=%s",
            payload.requestId,
            payload.organizationId,
            exc.provider,
            exc.message[:200],
        )
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.message,
        ) from exc

    logger.info(
        "Image generated req=%s org=%s provider=%s model=%s %sx%s latency_ms=%s",
        payload.requestId,
        payload.organizationId,
        result.provider,
        result.model,
        result.width,
        result.height,
        result.latency_ms,
    )
    return {
        "imageDataUrl": result.image_data_url,
        "mimeType": result.mime_type,
        "provider": result.provider,
        "model": result.model,
        "prompt": result.prompt,
        "width": result.width,
        "height": result.height,
        "latencyMs": result.latency_ms,
        **({"fallbackNotice": result.fallback_notice} if result.fallback_notice else {}),
    }
