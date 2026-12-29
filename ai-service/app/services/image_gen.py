"""Multi-provider AI image generation service with strict validation and safe fallback."""

from __future__ import annotations

import asyncio
import base64
import logging
import re
import time
from dataclasses import dataclass, replace
from typing import Any, Dict, List, Literal, Optional, Tuple
from urllib.parse import quote

import httpx

from app.config.settings import Settings, get_settings
from app.core.cooldown import (
    classify_cooldown_seconds,
    clear_cooldown,
    filter_ready_keys,
    mark_cooldown,
)

logger = logging.getLogger(__name__)

ImageProviderId = Literal[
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
AspectRatio = Literal["1:1", "16:9", "9:16", "4:3", "3:4"]

DEFAULT_NVIDIA_SD35_MODEL = "stabilityai/stable-diffusion-3.5-large"
DEFAULT_NVIDIA_KONTEXT_MODEL = "black-forest-labs/flux.1-kontext-dev"
DEFAULT_ZHIPU_BASE_URL = "https://open.bigmodel.cn/api/paas/v4"
DEFAULT_ZHIPU_IMAGE_MODEL = "cogview-3-flash"
DEFAULT_AI_HORDE_MODELS = ("Deliberate", "Realistic Vision", "DreamShaper", "stable_diffusion")
DEFAULT_REPLICATE_IMAGE_MODEL = "black-forest-labs/flux-1.1-pro"
DEFAULT_CF_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell"
DEFAULT_OPENROUTER_IMAGE_MODEL = "black-forest-labs/flux.1-schnell"
DEFAULT_OPENAI_IMAGE_MODELS = ("gpt-image-1", "dall-e-3")
DEFAULT_GEMINI_IMAGE_MODELS = ("gemini-2.5-flash-image", "gemini-3.1-flash-lite-image")
DEFAULT_HF_IMAGE_MODEL = "black-forest-labs/FLUX.1-schnell"
MAX_IMAGE_BYTES = 15 * 1024 * 1024
_CF_ACCOUNT_RE = re.compile(r"^[a-zA-Z0-9_-]{8,64}$")
_REPLICATE_MODEL_RE = re.compile(r"^[a-zA-Z0-9_-]+/[a-zA-Z0-9._-]+$")
_REPLICATE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{6,120}$")
_NVIDIA_GENAI_MODEL_RE = re.compile(r"^[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+$")
_DATA_IMAGE_RE = re.compile(r"^data:(image/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$")
_EXPLICIT_PROVIDERS = (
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
)
_NEGATIVE_QUALITY_PROMPT = "blurry, low quality, distorted, deformed, watermark, text artifacts"
_NVIDIA_SD35_ASPECT_RATIOS: Dict[str, str] = {
    "1:1": "1:1",
    "16:9": "16:9",
    "9:16": "9:16",
    "4:3": "3:2",
    "3:4": "2:3",
}
_CREATIVE_STYLE_CUES_RE = re.compile(
    r"\b(?:cyberpunk|anime|cartoon|neon|3d|render|painting|drawing|sketch|logo|icon|avatar|poster|wallpaper|futuristic|fantasy|sci-?fi|riding|flying|wearing|holding|walking|running|sitting|standing|playing|fighting|eating|dancing|sunset|sunrise|minimalist|abstract|cinematic|cute|glowing|glass|robot|cat|dog|puppy|kitten|orb|desk|office|car|mountain|spaceship|astronaut|dragon|monster|superhero|pixel|watercolor|oil|comic|vector|illustration|art|style|aesthetic|meme|with|on|in|at|under|holding)\b",
    re.IGNORECASE,
)

ASPECT_DIMENSIONS: Dict[str, Tuple[int, int]] = {
    "1:1": (1024, 1024),
    "16:9": (1024, 576),
    "9:16": (576, 1024),
    "4:3": (1024, 768),
    "3:4": (768, 1024),
}

ZHIPU_SIZES: Dict[str, str] = {
    "1:1": "1024x1024",
    "16:9": "1344x768",
    "9:16": "768x1344",
    "4:3": "1152x864",
    "3:4": "864x1152",
}

AI_HORDE_ANON_DIMENSIONS: Dict[str, Tuple[int, int]] = {
    "1:1": (512, 512),
    "16:9": (576, 384),
    "9:16": (384, 576),
    "4:3": (576, 448),
    "3:4": (448, 576),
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
    fallback_notice: Optional[str] = None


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


def _resolve_cf_creds(settings: Settings) -> Tuple[str, str]:
    account_id = (getattr(settings, "cloudflare_account_id", "") or getattr(settings, "cf_account_id", "") or "").strip()
    token = (getattr(settings, "cloudflare_api_token", "") or getattr(settings, "cf_api_token", "") or "").strip()
    return account_id, token


def list_image_providers() -> List[Dict[str, Any]]:
    """Returns safe metadata (no keys!) describing image generation providers."""
    settings = get_settings()
    has_nvidia = bool((getattr(settings, "nvidia_api_key", "") or "").strip())
    has_zhipu = bool((getattr(settings, "zhipu_api_key", "") or "").strip())
    has_horde_key = bool((getattr(settings, "ai_horde_api_key", "") or "").strip())
    has_replicate = bool((getattr(settings, "replicate_api_token", "") or "").strip())
    cf_acc, cf_tok = _resolve_cf_creds(settings)
    has_cf = bool(cf_acc and cf_tok)
    has_or = bool((settings.openrouter_api_key or "").strip())
    has_openai = bool((settings.openai_api_key or "").strip())
    has_gemini = bool((settings.gemini_api_key or "").strip())
    has_hf = bool((settings.hf_token or "").strip())
    has_polli_key = bool((settings.pollinations_api_key or "").strip())

    return [
        {
            "id": "wikimedia",
            "label": "Wikimedia • Real Photo Search (Free)",
            "model": "en.wikipedia.org pageimages",
            "available": True,
            "note": "Exact real photos for famous people, monuments & places (zero key needed)",
        },
        {
            "id": "nvidia_sd35",
            "label": "NVIDIA • Stable Diffusion 3.5 Large",
            "model": (getattr(settings, "nvidia_image_sd35_model", "") or DEFAULT_NVIDIA_SD35_MODEL).strip(),
            "available": has_nvidia,
            "note": "Ready (uses existing NVIDIA_API_KEY — high-detail text-to-image)" if has_nvidia else "Set NVIDIA_API_KEY",
        },
        {
            "id": "nvidia_kontext",
            "label": "NVIDIA • FLUX.1 Kontext Dev (Img Edit)",
            "model": (getattr(settings, "nvidia_image_kontext_model", "") or DEFAULT_NVIDIA_KONTEXT_MODEL).strip(),
            "available": has_nvidia,
            "note": "Ready (attach a reference photo to edit with FLUX.1 Kontext)" if has_nvidia else "Set NVIDIA_API_KEY",
        },
        {
            "id": "replicate",
            "label": "Replicate • FLUX.1 Pro",
            "model": (getattr(settings, "replicate_image_model", "") or DEFAULT_REPLICATE_IMAGE_MODEL).strip(),
            "available": has_replicate,
            "note": "Ready (premium photorealistic FLUX Pro)" if has_replicate else "Set REPLICATE_API_TOKEN",
        },
        {
            "id": "zhipu",
            "label": "Zhipu AI • CogView-3-Flash",
            "model": (getattr(settings, "zhipu_image_model", "") or DEFAULT_ZHIPU_IMAGE_MODEL).strip(),
            "available": has_zhipu,
            "note": "Ready (fast free-tier CogView-3-Flash)" if has_zhipu else "Set ZHIPU_API_KEY (open.bigmodel.cn / z.ai)",
        },
        {
            "id": "aihorde",
            "label": "AI Horde • Stable Diffusion (Free)" if not has_horde_key else "AI Horde • Stable Diffusion (Keyed)",
            "model": (getattr(settings, "ai_horde_model", "") or DEFAULT_AI_HORDE_MODELS[0]).strip(),
            "available": True,
            "note": "No API key needed (community GPU queue ~10-45s)" if not has_horde_key else "API key configured (priority queue)",
        },
        {
            "id": "openrouter",
            "label": "OpenRouter • Unified Images",
            "model": (settings.openrouter_image_model or DEFAULT_OPENROUTER_IMAGE_MODEL).strip(),
            "available": has_or,
            "note": "Ready (unified wallet)" if has_or else "Set OPENROUTER_API_KEY",
        },
        {
            "id": "cloudflare",
            "label": "Cloudflare • FLUX.1 Schnell (Free Daily)",
            "model": DEFAULT_CF_IMAGE_MODEL,
            "available": has_cf,
            "note": "Ready (10,000 free neurons/day)" if has_cf else "Set CLOUDFLARE_ACCOUNT_ID & CLOUDFLARE_API_TOKEN (free, no card)",
        },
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
            "note": "Requires HF_TOKEN with credits" if not has_hf else "Ready",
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


def _looks_like_real_photo_lookup(prompt: str) -> bool:
    """True for short proper-noun entity queries like 'modi', 'mahatma gandhi', 'taj mahal'."""
    clean = (prompt or "").strip()
    if not clean or len(clean) > 42:
        return False
    words = [w for w in clean.split() if w]
    if len(words) < 1 or len(words) > 4:
        return False
    if any(ch in clean for ch in (",", ";", ":", '"', "'", "?", "!")):
        return False
    if _CREATIVE_STYLE_CUES_RE.search(clean):
        return False
    return True


def _build_provider_order(
    preferred: Optional[str],
    settings: Settings,
    has_ref_image: bool = False,
) -> List[str]:
    choice = (preferred or settings.image_provider or "auto").lower().strip()
    if choice in _EXPLICIT_PROVIDERS:
        return [choice]

    # Auto order prioritizes higher-detail photorealistic providers over Cloudflare FLUX.1 Schnell.
    order: List[str] = []
    has_nvidia = bool((getattr(settings, "nvidia_api_key", "") or "").strip())
    if has_ref_image and has_nvidia:
        order.append("nvidia_kontext")
    if (getattr(settings, "replicate_api_token", "") or "").strip():
        order.append("replicate")
    if has_nvidia:
        order.append("nvidia_sd35")
    if (getattr(settings, "zhipu_api_key", "") or "").strip():
        order.append("zhipu")
    if (settings.openai_api_key or "").strip():
        order.append("openai")
    if (settings.gemini_api_key or "").strip():
        order.append("gemini")
    if (settings.openrouter_api_key or "").strip():
        order.append("openrouter")
    if (settings.hf_token or "").strip():
        order.append("huggingface")
    cf_acc, cf_tok = _resolve_cf_creds(settings)
    if cf_acc and cf_tok:
        order.append("cloudflare")
    order.append("aihorde")
    order.append("pollinations")
    return order


def _extract_nvidia_image_bytes(payload: Any, provider_id: str) -> Tuple[bytes, str]:
    b64_img: Optional[str] = None
    if isinstance(payload, dict):
        artifacts = payload.get("artifacts")
        if isinstance(artifacts, list) and artifacts and isinstance(artifacts[0], dict):
            b64_img = artifacts[0].get("base64")
        if not b64_img:
            cand = payload.get("image") or payload.get("artifact")
            if isinstance(cand, str):
                b64_img = cand
    if not b64_img or not isinstance(b64_img, str):
        raise ImageGenerationError(provider_id, "NVIDIA NIM response did not include base64 image data.")
    if b64_img.startswith("data:") and "," in b64_img:
        b64_img = b64_img.split(",", 1)[1]
    raw = base64.b64decode(b64_img)
    mime = _detect_image_mime(raw, "image/jpeg")
    if not mime:
        raise ImageGenerationError(provider_id, "NVIDIA NIM returned invalid image bytes.")
    return raw, mime


async def _generate_wikimedia(
    prompt: str,
    aspect_ratio: str,
) -> GeneratedImage:
    """Fetches a real public Wikipedia/Wikimedia Commons photo for famous people, places & entities."""
    width, height = _resolve_dimensions(aspect_ratio)
    headers = {"User-Agent": "RockAI/1.0 (https://nexus-ai-frontend-haen.onrender.com)"}
    started = time.perf_counter()

    async with httpx.AsyncClient(timeout=15.0, follow_redirects=True, headers=headers) as client:
        resp = await client.get(
            "https://en.wikipedia.org/w/api.php",
            params={
                "action": "query",
                "generator": "search",
                "gsrsearch": prompt,
                "gsrlimit": "5",
                "prop": "pageimages",
                "piprop": "thumbnail|original",
                "pithumbsize": "1024",
                "format": "json",
            },
        )
        if resp.status_code != 200:
            raise ImageGenerationError("wikimedia", f"Wikipedia lookup failed (HTTP {resp.status_code}).")

        pages_map = ((resp.json() or {}).get("query") or {}).get("pages") or {}
        if not isinstance(pages_map, dict) or not pages_map:
            raise ImageGenerationError("wikimedia", f"No Wikipedia photo found for '{prompt}'.", status_code=404)

        pages = sorted(pages_map.values(), key=lambda p: int(p.get("index") or 999))
        query_tokens = [tok for tok in re.split(r"[^a-z0-9]+", prompt.lower()) if len(tok) >= 3]
        chosen_url: Optional[str] = None
        chosen_title = ""

        for page in pages:
            title = str(page.get("title") or "").strip()
            low_title = title.lower()
            if query_tokens and not any(tok in low_title for tok in query_tokens):
                continue
            thumb = page.get("thumbnail") if isinstance(page.get("thumbnail"), dict) else {}
            orig = page.get("original") if isinstance(page.get("original"), dict) else {}
            cand_url = str(thumb.get("source") or orig.get("source") or "").strip()
            low_url = cand_url.lower().split("?", 1)[0]
            if not cand_url.startswith("https://upload.wikimedia.org/"):
                continue
            if low_url.endswith((".svg", ".tif", ".tiff", ".pdf", ".gif")):
                continue
            chosen_url = cand_url
            chosen_title = title
            break

        if not chosen_url:
            raise ImageGenerationError("wikimedia", f"No suitable real photo found on Wikimedia for '{prompt}'.", status_code=404)

        dl = await client.get(chosen_url)
        if dl.status_code != 200:
            raise ImageGenerationError("wikimedia", f"Failed to download Wikimedia photo (HTTP {dl.status_code}).")
        raw = dl.content
        mime = _detect_image_mime(raw, (dl.headers.get("content-type") or "").lower())
        if not mime:
            raise ImageGenerationError("wikimedia", "Wikimedia returned invalid image bytes.")

    return GeneratedImage(
        image_data_url=_to_data_url(raw, mime),
        mime_type=mime,
        provider="wikimedia",
        model=f"Wikipedia • {chosen_title}"[:110],
        prompt=prompt,
        width=width,
        height=height,
        latency_ms=int((time.perf_counter() - started) * 1000),
    )


async def _generate_nvidia_sd35(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    api_key = (getattr(settings, "nvidia_api_key", "") or "").strip()
    if not api_key:
        raise ImageGenerationError("nvidia_sd35", "NVIDIA_API_KEY is not configured.", status_code=400)

    width, height = _resolve_dimensions(aspect_ratio)
    default_model = (getattr(settings, "nvidia_image_sd35_model", "") or DEFAULT_NVIDIA_SD35_MODEL).strip()
    model_name = (
        requested_model.strip()
        if requested_model and _NVIDIA_GENAI_MODEL_RE.match(requested_model.strip())
        else default_model
    )
    url = f"https://ai.api.nvidia.com/v1/genai/{model_name}"
    nim_ratio = _NVIDIA_SD35_ASPECT_RATIOS.get(aspect_ratio, "1:1")
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    primary_payload = {
        "prompt": prompt,
        "negative_prompt": _NEGATIVE_QUALITY_PROMPT,
        "mode": "base",
        "cfg_scale": 4.5,
        "aspect_ratio": nim_ratio,
        "seed": 0,
        "steps": 30,
    }
    started = time.perf_counter()

    async with httpx.AsyncClient(timeout=55.0) as client:
        resp = await client.post(url, headers=headers, json=primary_payload)
        # Retry once with minimal schema if NIM variant rejects 'mode' or 'negative_prompt'
        if resp.status_code == 422 and any(k in resp.text.lower() for k in ("mode", "negative_prompt", "extra")):
            minimal_payload = {
                "prompt": prompt,
                "cfg_scale": 4.5,
                "aspect_ratio": nim_ratio,
                "seed": 0,
                "steps": 30,
            }
            resp = await client.post(url, headers=headers, json=minimal_payload)

    if resp.status_code != 200:
        raise ImageGenerationError(
            "nvidia_sd35",
            f"HTTP {resp.status_code}: {resp.text.replace(chr(10), ' ')[:180]}",
            status_code=502,
        )

    raw, mime = _extract_nvidia_image_bytes(resp.json(), "nvidia_sd35")
    return GeneratedImage(
        image_data_url=_to_data_url(raw, mime),
        mime_type=mime,
        provider="nvidia_sd35",
        model=model_name,
        prompt=prompt,
        width=width,
        height=height,
        latency_ms=int((time.perf_counter() - started) * 1000),
    )


async def _generate_nvidia_kontext(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
    image_data_url: Optional[str] = None,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    api_key = (getattr(settings, "nvidia_api_key", "") or "").strip()
    if not api_key:
        raise ImageGenerationError("nvidia_kontext", "NVIDIA_API_KEY is not configured.", status_code=400)
    clean_img = (image_data_url or "").strip()
    if not clean_img or not _DATA_IMAGE_RE.match(clean_img):
        raise ImageGenerationError(
            "nvidia_kontext",
            "FLUX.1 Kontext Dev edits a reference image. Please attach or paste a PNG/JPG/WEBP photo first, or select NVIDIA Stable Diffusion 3.5 Large / Replicate FLUX.1 Pro for text-to-image.",
            status_code=400,
        )

    width, height = _resolve_dimensions(aspect_ratio)
    default_model = (getattr(settings, "nvidia_image_kontext_model", "") or DEFAULT_NVIDIA_KONTEXT_MODEL).strip()
    model_name = (
        requested_model.strip()
        if requested_model and _NVIDIA_GENAI_MODEL_RE.match(requested_model.strip())
        else default_model
    )
    url = f"https://ai.api.nvidia.com/v1/genai/{model_name}"
    started = time.perf_counter()

    async with httpx.AsyncClient(timeout=55.0) as client:
        resp = await client.post(
            url,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Accept": "application/json",
                "Content-Type": "application/json",
            },
            json={
                "prompt": prompt,
                "image": clean_img,
                "cfg_scale": 3.5,
                "seed": 0,
                "steps": 30,
                "aspect_ratio": "match_input_image",
                "samples": 1,
            },
        )

    if resp.status_code != 200:
        raise ImageGenerationError(
            "nvidia_kontext",
            f"HTTP {resp.status_code}: {resp.text.replace(chr(10), ' ')[:180]}",
            status_code=502,
        )

    raw, mime = _extract_nvidia_image_bytes(resp.json(), "nvidia_kontext")
    return GeneratedImage(
        image_data_url=_to_data_url(raw, mime),
        mime_type=mime,
        provider="nvidia_kontext",
        model=model_name,
        prompt=prompt,
        width=width,
        height=height,
        latency_ms=int((time.perf_counter() - started) * 1000),
    )


async def _generate_zhipu(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    api_key = (getattr(settings, "zhipu_api_key", "") or "").strip()
    if not api_key:
        raise ImageGenerationError(
            "zhipu",
            "ZHIPU_API_KEY is not configured (get a free key at open.bigmodel.cn or z.ai).",
            status_code=400,
        )

    base_url = (getattr(settings, "zhipu_base_url", "") or DEFAULT_ZHIPU_BASE_URL).strip().rstrip("/")
    model_name = (
        requested_model.strip()
        if requested_model and requested_model.strip().lower().startswith("cogview")
        else (getattr(settings, "zhipu_image_model", "") or DEFAULT_ZHIPU_IMAGE_MODEL).strip()
    )
    size_str = ZHIPU_SIZES.get(aspect_ratio, "1024x1024")
    width, height = (int(part) for part in size_str.split("x", 1))
    url = f"{base_url}/images/generations"
    started = time.perf_counter()

    async with httpx.AsyncClient(timeout=45.0, follow_redirects=True) as client:
        resp = await client.post(
            url,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={
                "model": model_name,
                "prompt": prompt,
                "size": size_str,
            },
        )
        if resp.status_code != 200:
            raise ImageGenerationError(
                "zhipu",
                f"HTTP {resp.status_code}: {resp.text.replace(chr(10), ' ')[:180]}",
                status_code=502,
            )
        body = resp.json()
        item = (body.get("data") or [{}])[0] if isinstance(body, dict) else {}
        b64_data = item.get("b64_json") if isinstance(item, dict) else None
        img_url = item.get("url") if isinstance(item, dict) else None

        if isinstance(b64_data, str) and b64_data:
            raw = base64.b64decode(b64_data)
            mime = _detect_image_mime(raw, "image/png")
        elif isinstance(img_url, str) and img_url.startswith("https://"):
            dl = await client.get(img_url)
            if dl.status_code != 200:
                raise ImageGenerationError("zhipu", f"Failed to download CogView image (HTTP {dl.status_code}).")
            raw = dl.content
            mime = _detect_image_mime(raw, (dl.headers.get("content-type") or "").lower())
        else:
            raise ImageGenerationError("zhipu", "Zhipu AI response contained no image URL or base64 data.")

    if not mime:
        raise ImageGenerationError("zhipu", "Zhipu AI returned invalid image bytes.")

    return GeneratedImage(
        image_data_url=_to_data_url(raw, mime),
        mime_type=mime,
        provider="zhipu",
        model=model_name,
        prompt=prompt,
        width=width,
        height=height,
        latency_ms=int((time.perf_counter() - started) * 1000),
    )


async def _generate_aihorde(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    raw_key = (getattr(settings, "ai_horde_api_key", "") or "").strip()
    api_key = raw_key or "0000000000"
    is_anon = api_key == "0000000000"

    if is_anon:
        width, height = AI_HORDE_ANON_DIMENSIONS.get(aspect_ratio, (512, 512))
    else:
        width, height = _resolve_dimensions(aspect_ratio)

    preferred_model = (requested_model or getattr(settings, "ai_horde_model", "") or DEFAULT_AI_HORDE_MODELS[0]).strip()
    models = [preferred_model] + [m for m in DEFAULT_AI_HORDE_MODELS if m.lower() != preferred_model.lower()]
    headers = {
        "apikey": api_key,
        "Client-Agent": "RockAI:1.0:https://nexus-ai-frontend-haen.onrender.com",
        "Content-Type": "application/json",
    }
    started = time.perf_counter()
    deadline = time.monotonic() + 48.0

    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        submit = await client.post(
            "https://aihorde.net/api/v2/generate/async",
            headers=headers,
            json={
                "prompt": f"{prompt} ### {_NEGATIVE_QUALITY_PROMPT}",
                "params": {
                    "sampler_name": "k_euler",
                    "cfg_scale": 7.0,
                    "steps": 25 if is_anon else 30,
                    "width": width,
                    "height": height,
                    "n": 1,
                },
                "nsfw": False,
                "trusted_workers": False,
                "models": models,
            },
        )
        if submit.status_code not in (200, 202):
            raise ImageGenerationError(
                "aihorde",
                f"HTTP {submit.status_code}: {submit.text.replace(chr(10), ' ')[:180]}",
                status_code=502,
            )
        job_id = str((submit.json() or {}).get("id") or "").strip()
        if not job_id or not _REPLICATE_ID_RE.match(job_id):
            raise ImageGenerationError("aihorde", "AI Horde did not return a valid job ID.")

        done = False
        while time.monotonic() < deadline:
            await asyncio.sleep(2.5)
            check = await client.get(f"https://aihorde.net/api/v2/generate/check/{job_id}", headers=headers)
            if check.status_code == 200:
                cbody = check.json()
                if cbody.get("faulted"):
                    raise ImageGenerationError("aihorde", "AI Horde worker faulted while generating image.")
                if cbody.get("is_possible") is False:
                    raise ImageGenerationError("aihorde", "No AI Horde worker currently supports the requested model/size.")
                if cbody.get("done"):
                    done = True
                    break

        if not done:
            raise ImageGenerationError(
                "aihorde",
                "AI Horde free queue timed out after 48s. Add a free AI_HORDE_API_KEY or pick NVIDIA Stable Diffusion 3.5 Large.",
                status_code=504,
            )

        status_resp = await client.get(f"https://aihorde.net/api/v2/generate/status/{job_id}", headers=headers)
        if status_resp.status_code != 200:
            raise ImageGenerationError("aihorde", f"Failed to fetch AI Horde result (HTTP {status_resp.status_code}).")
        sbody = status_resp.json()
        gens = sbody.get("generations") if isinstance(sbody, dict) else None
        gen = gens[0] if isinstance(gens, list) and gens and isinstance(gens[0], dict) else {}
        img_field = gen.get("img")
        used_model = str(gen.get("model") or preferred_model)
        if not isinstance(img_field, str) or not img_field:
            raise ImageGenerationError("aihorde", "AI Horde completed without returning an image.")

        if img_field.startswith("https://"):
            dl = await client.get(img_field)
            if dl.status_code != 200:
                raise ImageGenerationError("aihorde", f"Failed to download AI Horde image (HTTP {dl.status_code}).")
            raw = dl.content
            mime = _detect_image_mime(raw, (dl.headers.get("content-type") or "").lower())
        else:
            b64_part = img_field.split(",", 1)[1] if img_field.startswith("data:") and "," in img_field else img_field
            raw = base64.b64decode(b64_part)
            mime = _detect_image_mime(raw, "image/webp")

    if not mime:
        raise ImageGenerationError("aihorde", "AI Horde returned invalid image bytes.")

    return GeneratedImage(
        image_data_url=_to_data_url(raw, mime),
        mime_type=mime,
        provider="aihorde",
        model=used_model,
        prompt=prompt,
        width=width,
        height=height,
        latency_ms=int((time.perf_counter() - started) * 1000),
    )


async def _generate_replicate(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    token = (getattr(settings, "replicate_api_token", "") or "").strip()
    if not token:
        raise ImageGenerationError("replicate", "REPLICATE_API_TOKEN is not configured.", status_code=400)

    width, height = _resolve_dimensions(aspect_ratio)
    default_model = (getattr(settings, "replicate_image_model", "") or DEFAULT_REPLICATE_IMAGE_MODEL).strip()
    model_name = (
        requested_model.strip()
        if requested_model and _REPLICATE_MODEL_RE.match(requested_model.strip())
        else default_model
    )
    if not _REPLICATE_MODEL_RE.match(model_name):
        raise ImageGenerationError("replicate", "Invalid Replicate model slug.", status_code=400)

    url = f"https://api.replicate.com/v1/models/{model_name}/predictions"
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Prefer": "wait=50",
    }
    started = time.perf_counter()
    deadline = time.monotonic() + 55.0

    async with httpx.AsyncClient(timeout=58.0, follow_redirects=True) as client:
        resp = await client.post(
            url,
            headers=headers,
            json={
                "input": {
                    "prompt": prompt,
                    "aspect_ratio": aspect_ratio,
                    "output_format": "webp",
                    "output_quality": 90,
                    "safety_tolerance": 2,
                }
            },
        )
        if resp.status_code not in (200, 201):
            raise ImageGenerationError(
                "replicate",
                f"HTTP {resp.status_code}: {resp.text.replace(chr(10), ' ')[:180]}",
                status_code=502,
            )
        body = resp.json()
        pred_status = str(body.get("status") or "")
        pred_id = str(body.get("id") or "")

        while pred_status in ("starting", "processing") and pred_id and _REPLICATE_ID_RE.match(pred_id) and time.monotonic() < deadline:
            await asyncio.sleep(2.0)
            poll = await client.get(
                f"https://api.replicate.com/v1/predictions/{pred_id}",
                headers={"Authorization": f"Bearer {token}"},
            )
            if poll.status_code != 200:
                break
            body = poll.json()
            pred_status = str(body.get("status") or "")

        if pred_status != "succeeded":
            err_detail = str(body.get("error") or f"status={pred_status or 'unknown'}")
            raise ImageGenerationError("replicate", f"Prediction did not succeed: {err_detail[:160]}")

        output = body.get("output")
        img_url = output[0] if isinstance(output, list) and output else output
        if not isinstance(img_url, str) or not img_url.startswith("https://"):
            raise ImageGenerationError("replicate", "Replicate response contained no valid HTTPS image URL.")

        dl = await client.get(img_url)
        if dl.status_code != 200:
            raise ImageGenerationError("replicate", f"Failed to download Replicate image (HTTP {dl.status_code}).")
        raw = dl.content
        mime = _detect_image_mime(raw, (dl.headers.get("content-type") or "").lower())

    if not mime:
        raise ImageGenerationError("replicate", "Replicate returned invalid image bytes.")

    return GeneratedImage(
        image_data_url=_to_data_url(raw, mime),
        mime_type=mime,
        provider="replicate",
        model=model_name,
        prompt=prompt,
        width=width,
        height=height,
        latency_ms=int((time.perf_counter() - started) * 1000),
    )


async def _generate_cloudflare(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    account_id, token = _resolve_cf_creds(settings)
    if not account_id or not token:
        raise ImageGenerationError(
            "cloudflare",
            "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are not configured.",
            status_code=400,
        )
    if not _CF_ACCOUNT_RE.match(account_id):
        raise ImageGenerationError("cloudflare", "Invalid CLOUDFLARE_ACCOUNT_ID format.", status_code=400)

    width, height = _resolve_dimensions(aspect_ratio)
    model_name = (
        requested_model
        if requested_model and requested_model.startswith("@cf/")
        else DEFAULT_CF_IMAGE_MODEL
    )
    url = f"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/{model_name}"
    started = time.perf_counter()

    async with httpx.AsyncClient(timeout=28.0) as client:
        resp = await client.post(
            url,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            json={"prompt": prompt, "steps": 4},
        )

    if resp.status_code != 200:
        raise ImageGenerationError(
            "cloudflare",
            f"HTTP {resp.status_code}: {resp.text.replace(chr(10), ' ')[:160]}",
            status_code=502,
        )

    ct = (resp.headers.get("content-type") or "").lower()
    raw: bytes
    if "application/json" in ct:
        payload = resp.json()
        b64_img = (payload.get("result") or {}).get("image") if isinstance(payload, dict) else None
        if not b64_img:
            raise ImageGenerationError("cloudflare", "Cloudflare returned JSON without image data.")
        if isinstance(b64_img, str) and "," in b64_img and b64_img.startswith("data:"):
            b64_img = b64_img.split(",", 1)[1]
        raw = base64.b64decode(b64_img)
        mime = _detect_image_mime(raw, "image/jpeg")
    else:
        raw = resp.content
        mime = _detect_image_mime(raw, ct)

    if not mime:
        raise ImageGenerationError("cloudflare", "Cloudflare returned invalid image bytes.")

    return GeneratedImage(
        image_data_url=_to_data_url(raw, mime),
        mime_type=mime,
        provider="cloudflare",
        model=model_name,
        prompt=prompt,
        width=width,
        height=height,
        latency_ms=int((time.perf_counter() - started) * 1000),
    )


async def _generate_openrouter(
    prompt: str,
    aspect_ratio: str,
    settings: Settings,
    requested_model: Optional[str] = None,
) -> GeneratedImage:
    api_key = (settings.openrouter_api_key or "").strip()
    if not api_key:
        raise ImageGenerationError("openrouter", "OPENROUTER_API_KEY is not configured.", status_code=400)

    width, height = _resolve_dimensions(aspect_ratio)
    model_name = (
        requested_model
        if requested_model and "/" in requested_model
        else (settings.openrouter_image_model or DEFAULT_OPENROUTER_IMAGE_MODEL).strip()
    )
    url = "https://openrouter.ai/api/v1/images/generations"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "HTTP-Referer": settings.openrouter_site_url,
        "X-Title": "RockAI",
    }
    started = time.perf_counter()

    async with httpx.AsyncClient(timeout=28.0, follow_redirects=True) as client:
        resp = await client.post(
            url,
            headers=headers,
            json={
                "model": model_name,
                "prompt": prompt,
                "size": f"{width}x{height}",
                "n": 1,
            },
        )
        if resp.status_code != 200:
            raise ImageGenerationError(
                "openrouter",
                f"HTTP {resp.status_code}: {resp.text.replace(chr(10), ' ')[:160]}",
                status_code=502,
            )
        body = resp.json()
        item = (body.get("data") or [{}])[0] if isinstance(body, dict) else {}
        b64_data = item.get("b64_json") if isinstance(item, dict) else None
        img_url = item.get("url") if isinstance(item, dict) else None

        if b64_data:
            raw = base64.b64decode(b64_data)
            mime = _detect_image_mime(raw, "image/png")
        elif isinstance(img_url, str) and img_url.startswith("https://"):
            dl = await client.get(img_url)
            if dl.status_code != 200:
                raise ImageGenerationError("openrouter", f"Failed to download generated image (HTTP {dl.status_code})")
            raw = dl.content
            mime = _detect_image_mime(raw, (dl.headers.get("content-type") or "").lower())
        else:
            raise ImageGenerationError("openrouter", "OpenRouter response contained no image data.")

    if not mime:
        raise ImageGenerationError("openrouter", "OpenRouter returned invalid image bytes.")

    return GeneratedImage(
        image_data_url=_to_data_url(raw, mime),
        mime_type=mime,
        provider="openrouter",
        model=model_name,
        prompt=prompt,
        width=width,
        height=height,
        latency_ms=int((time.perf_counter() - started) * 1000),
    )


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
    client = AsyncOpenAI(api_key=api_key, timeout=22.0)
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

    async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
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
                        f"{host_label}: free limit reached (~1 image / 45s per network). Add free Cloudflare Workers AI (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN) for 10,000 free neurons/day."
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
    image_data_url: Optional[str] = None,
) -> GeneratedImage:
    clean_prompt = (prompt or "").strip()
    if not clean_prompt:
        raise ImageGenerationError("validation", "Prompt cannot be empty.", status_code=400)

    settings = get_settings()
    safe_ratio = aspect_ratio if aspect_ratio in ASPECT_DIMENSIONS else "1:1"
    effective_provider = (preferred_provider or settings.image_provider or "auto").lower().strip()
    is_auto = effective_provider == "auto"
    has_ref_image = bool(image_data_url and _DATA_IMAGE_RE.match(image_data_url.strip()))
    raw_order = _build_provider_order(
        preferred_provider,
        settings,
        has_ref_image=has_ref_image,
    )
    errors: List[str] = []
    fallback_causes: List[str] = []

    if is_auto:
        order, skipped_msgs = filter_ready_keys(raw_order, "img")
        errors.extend(skipped_msgs)
        # For short real-world entity names (e.g. "modi", "mahatma gandhi", "taj mahal"),
        # check Wikimedia Commons/Wikipedia first for an exact authentic photo instead of drawing a random face.
        if not has_ref_image and _looks_like_real_photo_lookup(clean_prompt):
            try:
                return await _generate_wikimedia(clean_prompt, safe_ratio)
            except ImageGenerationError as wiki_exc:
                logger.info("Wikimedia auto-lookup skipped for %r: %s", clean_prompt, wiki_exc.message)
    else:
        order = raw_order

    for pid in order:
        try:
            if pid == "wikimedia":
                img = await _generate_wikimedia(clean_prompt, safe_ratio)
            elif pid == "nvidia_sd35":
                img = await _generate_nvidia_sd35(clean_prompt, safe_ratio, settings, requested_model)
            elif pid == "nvidia_kontext":
                img = await _generate_nvidia_kontext(clean_prompt, safe_ratio, settings, image_data_url, requested_model)
            elif pid == "zhipu":
                img = await _generate_zhipu(clean_prompt, safe_ratio, settings, requested_model)
            elif pid == "aihorde":
                img = await _generate_aihorde(clean_prompt, safe_ratio, settings, requested_model)
            elif pid == "replicate":
                img = await _generate_replicate(clean_prompt, safe_ratio, settings, requested_model)
            elif pid == "cloudflare":
                img = await _generate_cloudflare(clean_prompt, safe_ratio, settings, requested_model)
            elif pid == "openrouter":
                img = await _generate_openrouter(clean_prompt, safe_ratio, settings, requested_model)
            elif pid == "openai":
                img = await _generate_openai(clean_prompt, safe_ratio, settings, requested_model)
            elif pid == "gemini":
                img = await _generate_gemini(clean_prompt, safe_ratio, settings, requested_model)
            elif pid == "huggingface":
                img = await _generate_huggingface(clean_prompt, safe_ratio, settings, requested_model)
            elif pid == "pollinations":
                img = await _generate_pollinations(clean_prompt, safe_ratio, settings)
            else:
                continue
            clear_cooldown(f"img:{pid}")
            if fallback_causes:
                return replace(img, fallback_notice=f"Fallback from {fallback_causes[0][:140]}")
            return img
        except ImageGenerationError as exc:
            logger.warning("Image provider %s failed: %s", pid, exc.message)
            if exc.status_code != 400:
                cd_secs, cd_reason = classify_cooldown_seconds(exc.message, is_image=True)
                if cd_secs > 0:
                    mark_cooldown(f"img:{pid}", cd_secs, cd_reason)
            elif not is_auto:
                raise
            detail = f"{pid}: {exc.message}"
            errors.append(detail)
            fallback_causes.append(detail)
        except Exception as exc:
            msg = str(exc).replace("\n", " ")[:180]
            logger.warning("Unexpected error from image provider %s: %s", pid, msg)
            cd_secs, cd_reason = classify_cooldown_seconds(msg, is_image=True)
            if cd_secs > 0:
                mark_cooldown(f"img:{pid}", cd_secs, cd_reason)
            detail = f"{pid}: {msg}"
            errors.append(detail)
            fallback_causes.append(detail)

    raise ImageGenerationError(
        "all",
        "Image generation failed across all tried providers. " + " | ".join(errors),
        status_code=502,
    )
