"""Multi-provider AI image generation service with strict validation and safe fallback."""

from __future__ import annotations

import asyncio
import base64
import logging
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Literal, Optional, Tuple
from urllib.parse import quote

import httpx

from app.config.settings import Settings, get_settings

logger = logging.getLogger(__name__)

ImageProviderId = Literal["auto", "openai", "gemini", "huggingface", "pollinations"]
AspectRatio = Literal["1:1", "16:9", "9:16", "4:3", "3:4"]

DEFAULT_OPENAI_IMAGE_MODELS = ("gpt-image-1", "dall-e-3")
DEFAULT_GEMINI_IMAGE_MODELS = ("gemini-2.5-flash-image", "gemini-3.1-flash-lite-image")
DEFAULT_HF_IMAGE_MODEL = "black-forest-labs/FLUX.1-schnell"
MAX_IMAGE_BYTES = 15 * 1024 * 1024

ASPECT_DIMENSIONS: Dict[str, Tuple[int, int]] = {
    "1:1": (1024, 1024),
    "16:9": (1024, 576),
    "9:16": (576, 1024),
    "4:3": (1024, 768),
    "3:4": (768, 1024),
}

OPENAI_SIZES: Dict[str, str] = {
    "1:1": "1024x1024",
    "16:9": "1536x1024",
    "9:16": "1024x1536",
    "4:3": "1536x1024",
    "3:4": "1024x1536",
}

DALLE3_SIZES: Dict[str, str] = {
    "1:1": "1024x1024",
    "16:9": "1792x1024",
    "9:16": "1024x1792",
    "4:3": "1024x1024",
    "3:4": "1024x1024",
}

# Fixed allowlist of upstream hosts (SSRF-safe).
POLLINATIONS_KEYED_ENDPOINT = ("gen.pollinations.ai", "https://gen.pollinations.ai/image/{prompt}")
POLLINATIONS_FREE_ENDPOINT = ("image.pollinations.ai", "https://image.pollinations.ai/prompt/{prompt}")


@dataclass(frozen=True)
class GeneratedImage:
    image_data_url: str
    mime_type: str
    provider: str
    model: str
    prompt: str
    width: int
    height: int
    latency_ms: int


class ImageGenerationError(Exception):
    def __init__(self, provider: str, message: str, status_code: int = 502):
        super().__init__(message)
        self.provider = provider
        self.message = message
        self.status_code = status_code


def _detect_image_mime(data: bytes, header_mime: str = "") -> Optional[str]:
    """Validates actual image magic bytes so HTML/JSON error bodies never sneak through."""
    if not data or len(data) < 12 or len(data) > MAX_IMAGE_BYTES:
        return None
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if header_mime.startswith("image/") and not data.lstrip().startswith((b"{", b"<")):
        return header_mime.split(";")[0].strip().lower()
    return None


def _to_data_url(data: bytes, mime_type: str) -> str:
    return f"data:{mime_type};base64,{base64.b64encode(data).decode('ascii')}"


def _resolve_dimensions(aspect_ratio: str) -> Tuple[int, int]:
    return ASPECT_DIMENSIONS.get(aspect_ratio, ASPECT_DIMENSIONS["1:1"])


def list_image_providers() -> List[Dict[str, Any]]:
    """Returns safe metadata (no keys!) describing image generation providers."""
    settings = get_settings()
    has_openai = bool((settings.openai_api_key or "").strip())
    has_gemini = bool((settings.gemini_api_key or "").strip())
    has_hf = bool((settings.hf_token or "").strip())
    has_polli_key = bool((settings.pollinations_api_key or "").strip())

    return [
        {
            "id": "pollinations",
            "label": "Pollinations (Free)" if not has_polli_key else "Pollinations Pro",
            "model": "flux / turbo",
            "available": True,
            "note": "No API key needed (free tier ~1 image / 45s per network)" if not has_polli_key else "API key configured",
        },
        {
            "id": "huggingface",
            "label": "Hugging Face • FLUX.1 Schnell",
            "model": DEFAULT_HF_IMAGE_MODEL,
            "available": has_hf,
            "note": "Set HF_TOKEN for fast FLUX generation" if not has_hf else "Ready",
        },
        {
            "id": "openai",
            "label": "OpenAI • GPT Image 1",
            "model": DEFAULT_OPENAI_IMAGE_MODELS[0],
            "available": has_openai,
            "note": "Requires OpenAI API billing credits" if has_openai else "Set OPENAI_API_KEY",
        },
        {
            "id": "gemini",
            "label": "Gemini • Flash Image",
            "model": DEFAULT_GEMINI_IMAGE_MODELS[0],
            "available": has_gemini,
            "note": "Requires Gemini billing (free tier quota is 0)" if has_gemini else "Set GEMINI_API_KEY",
        },
    ]


def _build_provider_order(preferred: Optional[str], settings: Settings) -> List[str]:
    choice = (preferred or settings.image_provider or "auto").lower().strip()
    if choice in ("openai", "gemini", "huggingface", "pollinations"):
        return [choice]

    # Auto order: fast keyed open-weights (HF), paid high-quality (OpenAI, Gemini), then zero-key free fallback (Pollinations).
    order: List[str] = []
    if (settings.hf_token or "").strip():
        order.append("huggingface")
    if (settings.openai_api_key or "").strip():
        order.append("openai")
    if (settings.gemini_api_key or "").strip():
        order.append("gemini")
    order.append("pollinations")
    return order


async def _generate_openai(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    api_key = (settings.openai_api_key or "").strip()
    if not api_key:
        raise ImageGenerationError("openai", "OPENAI_API_KEY is not configured.", status_code=400)

    from openai import AsyncOpenAI

    width, height = _resolve_dimensions(aspect_ratio)
    client = AsyncOpenAI(api_key=api_key, timeout=50.0)
    models = [requested_model] if requested_model and requested_model.startswith(("gpt-image", "dall-e")) else list(DEFAULT_OPENAI_IMAGE_MODELS)
    errors: List[str] = []

    for model_name in models:
        try:
            started = time.perf_counter()
            if model_name.startswith("dall-e"):
                resp = await client.images.generate(
                    model=model_name,
                    prompt=prompt,
                    size=DALLE3_SIZES.get(aspect_ratio, "1024x1024"),  # type: ignore[arg-type]
                    response_format="b64_json",
                    n=1,
                )
            else:
                resp = await client.images.generate(
                    model=model_name,
                    prompt=prompt,
                    size=OPENAI_SIZES.get(aspect_ratio, "1024x1024"),  # type: ignore[arg-type]
                    n=1,
                )
            item = resp.data[0] if resp.data else None
            b64_data = getattr(item, "b64_json", None) if item else None
            if not b64_data:
                raise ImageGenerationError("openai", f"{model_name} returned empty image data.")
            raw = base64.b64decode(b64_data)
            mime = _detect_image_mime(raw, "image/png")
            if not mime:
                raise ImageGenerationError("openai", f"{model_name} returned invalid image bytes.")
            return GeneratedImage(
                image_data_url=_to_data_url(raw, mime),
                mime_type=mime,
                provider="openai",
                model=model_name,
                prompt=prompt,
                width=width,
                height=height,
                latency_ms=int((time.perf_counter() - started) * 1000),
            )
        except Exception as exc:
            msg = str(exc).replace("\n", " ")[:180]
            errors.append(f"{model_name}: {msg}")
            if "insufficient_quota" in msg.lower() or "billing" in msg.lower() or "429" in msg:
                break

    raise ImageGenerationError("openai", " | ".join(errors) or "OpenAI image generation failed.")


def _generate_gemini_sync(
    prompt: str,
    aspect_ratio: str,
    api_key: str,
    models: List[str],
) -> GeneratedImage:
    from google import genai
    from google.genai import types

    width, height = _resolve_dimensions(aspect_ratio)
    client = genai.Client(api_key=api_key)
    errors: List[str] = []

    for model_name in models:
        try:
            started = time.perf_counter()
            response = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_modalities=["IMAGE"],
                    image_config=types.ImageConfig(aspect_ratio=aspect_ratio),
                ),
            )
            for cand in response.candidates or []:
                content = getattr(cand, "content", None)
                parts = getattr(content, "parts", None) or []
                for part in parts:
                    inline = getattr(part, "inline_data", None)
                    data = getattr(inline, "data", None) if inline else None
                    if data:
                        raw = data if isinstance(data, (bytes, bytearray)) else base64.b64decode(data)
                        mime = _detect_image_mime(bytes(raw), getattr(inline, "mime_type", "image/png") or "image/png")
                        if mime:
                            return GeneratedImage(
                                image_data_url=_to_data_url(bytes(raw), mime),
                                mime_type=mime,
                                provider="gemini",
                                model=model_name,
                                prompt=prompt,
                                width=width,
                                height=height,
                                latency_ms=int((time.perf_counter() - started) * 1000),
                            )
            errors.append(f"{model_name}: response contained no image bytes")
        except Exception as exc:
            msg = str(exc).replace("\n", " ")[:180]
            if "429" in msg or "RESOURCE_EXHAUSTED" in msg:
                errors.append(f"{model_name}: quota exhausted (Gemini image models require paid billing)")
                break
            errors.append(f"{model_name}: {msg}")

    raise ImageGenerationError("gemini", " | ".join(errors) or "Gemini image generation failed.")


async def _generate_gemini(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    api_key = (settings.gemini_api_key or "").strip()
    if not api_key:
        raise ImageGenerationError("gemini", "GEMINI_API_KEY is not configured.", status_code=400)

    models = (
        [requested_model]
        if requested_model and requested_model.startswith("gemini")
        else list(DEFAULT_GEMINI_IMAGE_MODELS)
    )
    return await asyncio.to_thread(_generate_gemini_sync, prompt, aspect_ratio, api_key, models)


async def _generate_huggingface(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    token = (settings.hf_token or "").strip()
    if not token:
        raise ImageGenerationError("huggingface", "HF_TOKEN is not configured.", status_code=400)

    width, height = _resolve_dimensions(aspect_ratio)
    model_name = (
        requested_model
        if requested_model and "/" in requested_model
        else DEFAULT_HF_IMAGE_MODEL
    )
    url = f"https://router.huggingface.co/hf-inference/models/{model_name}"
    started = time.perf_counter()

    async with httpx.AsyncClient(timeout=55.0) as client:
        resp = await client.post(
            url,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json={
                "inputs": prompt,
                "parameters": {"width": width, "height": height, "num_inference_steps": 4},
            },
        )

    if resp.status_code != 200:
        raise ImageGenerationError(
            "huggingface",
            f"HTTP {resp.status_code}: {resp.text.replace(chr(10), ' ')[:160]}",
            status_code=502,
        )

    mime = _detect_image_mime(resp.content, resp.headers.get("content-type", ""))
    if not mime:
        raise ImageGenerationError("huggingface", "Upstream returned non-image content.")

    return GeneratedImage(
        image_data_url=_to_data_url(resp.content, mime),
        mime_type=mime,
        provider="huggingface",
        model=model_name,
        prompt=prompt,
        width=width,
        height=height,
        latency_ms=int((time.perf_counter() - started) * 1000),
    )


async def _generate_pollinations(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
) -> GeneratedImage:
    width, height = _resolve_dimensions(aspect_ratio)
    encoded_prompt = quote(prompt.strip(), safe="")
    headers: Dict[str, str] = {"Accept": "image/*"}
    api_key = (settings.pollinations_api_key or "").strip()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    params = {"width": str(width), "height": str(height), "nologo": "true"}
    endpoints = (
        (POLLINATIONS_KEYED_ENDPOINT, POLLINATIONS_FREE_ENDPOINT)
        if api_key
        else (POLLINATIONS_FREE_ENDPOINT,)
    )
    errors: List[str] = []

    async with httpx.AsyncClient(timeout=50.0, follow_redirects=True) as client:
        for host_label, template in endpoints:
            url = template.format(prompt=encoded_prompt)
            try:
                started = time.perf_counter()
                resp = await client.get(url, params=params, headers=headers)
                ct = (resp.headers.get("content-type") or "").lower()
                if resp.status_code == 200:
                    mime = _detect_image_mime(resp.content, ct)
                    if mime:
                        return GeneratedImage(
                            image_data_url=_to_data_url(resp.content, mime),
                            mime_type=mime,
                            provider="pollinations",
                            model=host_label,
                            prompt=prompt,
                            width=width,
                            height=height,
                            latency_ms=int((time.perf_counter() - started) * 1000),
                        )
                    errors.append(f"{host_label}: returned non-image body")
                elif resp.status_code == 402:
                    errors.append(
                        f"{host_label}: free rate limit reached (~1 image / 45s per network). Wait a moment or add HF_TOKEN / POLLINATIONS_API_KEY."
                    )
                elif resp.status_code == 401:
                    errors.append(f"{host_label}: API key required or invalid (set POLLINATIONS_API_KEY).")
                else:
                    if "json" in ct or "text" in ct:
                        snippet = resp.text.replace("\n", " ")[:140]
                    else:
                        snippet = f"temporary upstream error ({ct or 'non-text response'})"
                    errors.append(f"{host_label}: HTTP {resp.status_code} {snippet}")
            except httpx.HTTPError as exc:
                errors.append(f"{host_label}: {str(exc)[:140]}")

    raise ImageGenerationError("pollinations", " | ".join(errors) or "Pollinations request failed.")


async def generate_image(
    prompt: str,
    aspect_ratio: str = "1:1",
    preferred_provider: Optional[str] = None,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    clean_prompt = (prompt or "").strip()
    if not clean_prompt:
        raise ImageGenerationError("validation", "Prompt cannot be empty.", status_code=400)

    settings = get_settings()
    safe_ratio = aspect_ratio if aspect_ratio in ASPECT_DIMENSIONS else "1:1"
    order = _build_provider_order(preferred_provider, settings)
    errors: List[str] = []

    for pid in order:
        try:
            if pid == "openai":
                return await _generate_openai(clean_prompt, safe_ratio, settings, requested_model)
            if pid == "gemini":
                return await _generate_gemini(clean_prompt, safe_ratio, settings, requested_model)
            if pid == "huggingface":
                return await _generate_huggingface(clean_prompt, safe_ratio, settings, requested_model)
            if pid == "pollinations":
                return await _generate_pollinations(clean_prompt, safe_ratio, settings)
        except ImageGenerationError as exc:
            logger.warning("Image provider %s failed: %s", pid, exc.message)
            errors.append(f"{pid}: {exc.message}")
        except Exception as exc:
            msg = str(exc).replace("\n", " ")[:180]
            logger.warning("Unexpected error from image provider %s: %s", pid, msg)
            errors.append(f"{pid}: {msg}")

    raise ImageGenerationError(
        "all",
        "Image generation failed across all tried providers. " + " | ".join(errors),
        status_code=502,
    )
