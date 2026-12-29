"""Unit tests for multi-provider image generation service and FastAPI route."""

from __future__ import annotations

import base64
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient

from app.core.cooldown import clear_all_cooldowns
from app.main import create_app


@pytest.fixture(autouse=True)
def _reset_cooldowns():
    clear_all_cooldowns()
    yield
    clear_all_cooldowns()
from app.services.image_gen import (
    ImageGenerationError,
    _build_provider_order,
    _detect_image_mime,
    _looks_like_real_photo_lookup,
    generate_image,
    list_image_providers,
)

# Minimal valid PNG header + bytes
FAKE_PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
FAKE_JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


def test_detect_image_mime_validates_magic_bytes():
    assert _detect_image_mime(FAKE_PNG, "image/png") == "image/png"
    assert _detect_image_mime(FAKE_JPEG, "image/jpeg") == "image/jpeg"
    assert _detect_image_mime(b'{"error":"rate limit"}', "application/json") is None
    assert _detect_image_mime(b"<html>bad</html>", "image/png") is None
    assert _detect_image_mime(b"tiny", "image/png") is None


def _blank_settings(**overrides):
    s = MagicMock()
    s.image_provider = "auto"
    s.image_model = ""
    s.nvidia_api_key = ""
    s.nvidia_image_sd35_model = "stabilityai/stable-diffusion-3.5-large"
    s.nvidia_image_kontext_model = "black-forest-labs/flux.1-kontext-dev"
    s.zhipu_api_key = ""
    s.zhipu_base_url = "https://open.bigmodel.cn/api/paas/v4"
    s.zhipu_image_model = "cogview-3-flash"
    s.ai_horde_api_key = ""
    s.ai_horde_model = "Deliberate"
    s.replicate_api_token = ""
    s.replicate_image_model = "black-forest-labs/flux-1.1-pro"
    s.cloudflare_account_id = ""
    s.cloudflare_api_token = ""
    s.cf_account_id = ""
    s.cf_api_token = ""
    s.openrouter_api_key = ""
    s.openrouter_image_model = "black-forest-labs/flux.1-schnell"
    s.openrouter_site_url = "https://nexus-ai-frontend-haen.onrender.com"
    s.hf_token = ""
    s.openai_api_key = ""
    s.gemini_api_key = ""
    s.pollinations_api_key = ""
    for k, v in overrides.items():
        setattr(s, k, v)
    return s


def test_list_image_providers_never_leaks_keys(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "secret-gemini-value")
    monkeypatch.setenv("HF_TOKEN", "secret-hf-value")
    monkeypatch.setenv("REPLICATE_API_TOKEN", "secret-replicate-value")
    monkeypatch.setenv("ZHIPU_API_KEY", "secret-zhipu-value")
    from app.config.settings import get_settings

    get_settings.cache_clear()
    providers = list_image_providers()
    serialized = str(providers)
    assert "secret-gemini-value" not in serialized
    assert "secret-hf-value" not in serialized
    assert "secret-replicate-value" not in serialized
    assert "secret-zhipu-value" not in serialized
    ids = {p["id"] for p in providers}
    assert {
        "wikimedia",
        "nvidia_sd35",
        "nvidia_kontext",
        "replicate",
        "zhipu",
        "aihorde",
        "cloudflare",
        "openrouter",
        "pollinations",
        "huggingface",
        "openai",
        "gemini",
    } == ids
    get_settings.cache_clear()


def test_provider_order_respects_configured_keys():
    s = _blank_settings(openai_api_key="sk-test", gemini_api_key="gm-test")
    assert _build_provider_order(None, s) == ["openai", "gemini", "aihorde", "pollinations"]
    assert _build_provider_order("gemini", s) == ["gemini"]
    s.hf_token = "hf-test"
    assert _build_provider_order("auto", s) == ["openai", "gemini", "huggingface", "aihorde", "pollinations"]
    s.openrouter_api_key = "sk-or-test"
    assert _build_provider_order("auto", s) == ["openai", "gemini", "openrouter", "huggingface", "aihorde", "pollinations"]
    s.cloudflare_account_id = "abcdef1234567890"
    s.cloudflare_api_token = "cf-secret"
    assert _build_provider_order("auto", s) == [
        "openai",
        "gemini",
        "openrouter",
        "huggingface",
        "cloudflare",
        "aihorde",
        "pollinations",
    ]
    s.nvidia_api_key = "nvapi-test"
    s.zhipu_api_key = "zp-test"
    s.replicate_api_token = "r8-test"
    assert _build_provider_order("auto", s)[:4] == ["replicate", "nvidia_sd35", "zhipu", "openai"]
    assert _build_provider_order("auto", s, has_ref_image=True)[0] == "nvidia_kontext"


@pytest.mark.asyncio
async def test_generate_image_falls_back_to_pollinations_on_gemini_429():
    fake_settings = _blank_settings(gemini_api_key="gm-test")

    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.content = FAKE_JPEG
    fake_resp.headers = {"content-type": "image/jpeg"}

    mock_client = AsyncMock()
    mock_client.get.return_value = fake_resp
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch(
            "app.services.image_gen._generate_gemini",
            side_effect=ImageGenerationError("gemini", "quota exhausted"),
        ),
        patch(
            "app.services.image_gen._generate_aihorde",
            side_effect=ImageGenerationError("aihorde", "queue busy"),
        ),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        img = await generate_image("a warm glass office", aspect_ratio="16:9")

    assert img.provider == "pollinations"
    assert img.mime_type == "image/jpeg"
    assert img.width == 1024 and img.height == 576
    assert img.image_data_url.startswith("data:image/jpeg;base64,")
    decoded = base64.b64decode(img.image_data_url.split(",", 1)[1])
    assert decoded == FAKE_JPEG


@pytest.mark.asyncio
async def test_generate_image_empty_prompt_rejected():
    with pytest.raises(ImageGenerationError) as exc:
        await generate_image("   ")
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_generate_image_reports_per_provider_errors_when_all_fail():
    fake_settings = _blank_settings(gemini_api_key="gm-test")

    mock_client = AsyncMock()
    mock_client.get.side_effect = httpx.ConnectError("offline")
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch(
            "app.services.image_gen._generate_gemini",
            side_effect=ImageGenerationError("gemini", "billing required"),
        ),
        patch(
            "app.services.image_gen._generate_aihorde",
            side_effect=ImageGenerationError("aihorde", "offline"),
        ),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        with pytest.raises(ImageGenerationError) as exc:
            await generate_image("a sunset mountain")

    assert "gemini: billing required" in exc.value.message
    assert "aihorde: offline" in exc.value.message
    assert "pollinations:" in exc.value.message


@pytest.mark.asyncio
async def test_pollinations_sanitizes_binary_error_and_skips_keyed_host_without_key():
    fake_settings = MagicMock()
    fake_settings.image_provider = "pollinations"
    fake_settings.image_model = ""
    fake_settings.cloudflare_account_id = ""
    fake_settings.cloudflare_api_token = ""
    fake_settings.cf_account_id = ""
    fake_settings.cf_api_token = ""
    fake_settings.openrouter_api_key = ""
    fake_settings.hf_token = ""
    fake_settings.openai_api_key = ""
    fake_settings.gemini_api_key = ""
    fake_settings.pollinations_api_key = ""

    fake_resp = MagicMock()
    fake_resp.status_code = 503
    fake_resp.content = FAKE_JPEG
    fake_resp.text = "JFIF_GARBAGE"
    fake_resp.headers = {"content-type": "image/jpeg"}

    mock_client = AsyncMock()
    mock_client.get.return_value = fake_resp
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        with pytest.raises(ImageGenerationError) as exc:
            await generate_image("a cat")

    assert mock_client.get.call_count == 1
    called_url = mock_client.get.call_args[0][0]
    assert called_url.startswith("https://image.pollinations.ai/prompt/")
    assert "JFIF_GARBAGE" not in exc.value.message
    assert "temporary upstream error" in exc.value.message


@pytest.mark.asyncio
async def test_cloudflare_generates_valid_base64_image():
    fake_settings = MagicMock()
    fake_settings.image_provider = "cloudflare"
    fake_settings.image_model = ""
    fake_settings.cloudflare_account_id = "abcdef1234567890"
    fake_settings.cloudflare_api_token = "cf-secret-token"
    fake_settings.cf_account_id = ""
    fake_settings.cf_api_token = ""
    fake_settings.openrouter_api_key = ""
    fake_settings.hf_token = ""
    fake_settings.openai_api_key = ""
    fake_settings.gemini_api_key = ""
    fake_settings.pollinations_api_key = ""

    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.headers = {"content-type": "application/json"}
    fake_resp.json.return_value = {"success": True, "result": {"image": base64.b64encode(FAKE_JPEG).decode("ascii")}}

    mock_client = AsyncMock()
    mock_client.post.return_value = fake_resp
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        img = await generate_image("a neon city", aspect_ratio="1:1")

    assert img.provider == "cloudflare"
    assert img.model == "@cf/black-forest-labs/flux-1-schnell"
    assert img.mime_type == "image/jpeg"
    assert img.image_data_url.startswith("data:image/jpeg;base64,")


@pytest.mark.asyncio
async def test_openrouter_image_generation_parses_b64():
    fake_settings = MagicMock()
    fake_settings.image_provider = "openrouter"
    fake_settings.image_model = ""
    fake_settings.openrouter_api_key = "sk-or-test"
    fake_settings.openrouter_image_model = "black-forest-labs/flux.1-schnell"
    fake_settings.openrouter_site_url = "https://nexus-ai-frontend-haen.onrender.com"
    fake_settings.cloudflare_account_id = ""
    fake_settings.cloudflare_api_token = ""
    fake_settings.cf_account_id = ""
    fake_settings.cf_api_token = ""
    fake_settings.hf_token = ""
    fake_settings.openai_api_key = ""
    fake_settings.gemini_api_key = ""
    fake_settings.pollinations_api_key = ""

    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.json.return_value = {"data": [{"b64_json": base64.b64encode(FAKE_PNG).decode("ascii")}]}

    mock_client = AsyncMock()
    mock_client.post.return_value = fake_resp
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        img = await generate_image("glowing orange orb", aspect_ratio="1:1")

    assert img.provider == "openrouter"
    assert img.model == "black-forest-labs/flux.1-schnell"
    assert img.mime_type == "image/png"
    assert img.image_data_url.startswith("data:image/png;base64,")


@pytest.mark.asyncio
async def test_nvidia_sd35_generates_valid_base64_image():
    fake_settings = _blank_settings(image_provider="nvidia_sd35", nvidia_api_key="nvapi-test")

    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.json.return_value = {"artifacts": [{"base64": base64.b64encode(FAKE_JPEG).decode("ascii")}]}

    mock_client = AsyncMock()
    mock_client.post.return_value = fake_resp
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        img = await generate_image("cinematic portrait at golden hour", aspect_ratio="4:3")

    assert img.provider == "nvidia_sd35"
    assert img.model == "stabilityai/stable-diffusion-3.5-large"
    assert img.mime_type == "image/jpeg"
    assert mock_client.post.call_args[0][0].endswith("/stabilityai/stable-diffusion-3.5-large")
    sent_json = mock_client.post.call_args.kwargs["json"]
    assert sent_json["mode"] == "base"
    assert sent_json["aspect_ratio"] == "3:2"


@pytest.mark.asyncio
async def test_wikimedia_lookup_returns_real_photo_for_entity_queries():
    assert _looks_like_real_photo_lookup("modi") is True
    assert _looks_like_real_photo_lookup("mahatma gandhi") is True
    assert _looks_like_real_photo_lookup("cute puppy") is False
    assert _looks_like_real_photo_lookup("a neon city") is False
    assert _looks_like_real_photo_lookup("modi wearing sunglasses") is False

    wiki_json = {
        "query": {
            "pages": {
                "1": {
                    "index": 1,
                    "title": "Narendra Modi",
                    "thumbnail": {"source": "https://upload.wikimedia.org/wikipedia/commons/modi.jpg"},
                }
            }
        }
    }
    search_resp = MagicMock()
    search_resp.status_code = 200
    search_resp.json.return_value = wiki_json

    dl_resp = MagicMock()
    dl_resp.status_code = 200
    dl_resp.content = FAKE_JPEG
    dl_resp.headers = {"content-type": "image/jpeg"}

    mock_client = AsyncMock()
    mock_client.get.side_effect = [search_resp, dl_resp]
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    fake_settings = _blank_settings()
    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        img = await generate_image("modi", aspect_ratio="1:1")

    assert img.provider == "wikimedia"
    assert "Narendra Modi" in img.model
    assert img.mime_type == "image/jpeg"


@pytest.mark.asyncio
async def test_auto_mode_sets_fallback_notice_when_primary_fails():
    fake_settings = _blank_settings(
        nvidia_api_key="nvapi-test",
        cloudflare_account_id="abcdef1234567890",
        cloudflare_api_token="cf-tok",
    )
    cf_img_resp = MagicMock()
    cf_img_resp.status_code = 200
    cf_img_resp.headers = {"content-type": "application/json"}
    cf_img_resp.json.return_value = {"result": {"image": base64.b64encode(FAKE_JPEG).decode("ascii")}}

    mock_client = AsyncMock()
    mock_client.post.return_value = cf_img_resp
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch(
            "app.services.image_gen._generate_nvidia_sd35",
            side_effect=ImageGenerationError("nvidia_sd35", "HTTP 403 forbidden"),
        ),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        img = await generate_image("a neon futuristic city", aspect_ratio="1:1")

    assert img.provider == "cloudflare"
    assert img.fallback_notice is not None
    assert "nvidia_sd35" in img.fallback_notice


@pytest.mark.asyncio
async def test_nvidia_kontext_requires_ref_image_and_succeeds_with_one():
    fake_settings = _blank_settings(image_provider="nvidia_kontext", nvidia_api_key="nvapi-test")
    with patch("app.services.image_gen.get_settings", return_value=fake_settings):
        with pytest.raises(ImageGenerationError) as exc:
            await generate_image("make background snowy")
    assert exc.value.status_code == 400
    assert "reference image" in exc.value.message.lower()

    fake_resp = MagicMock()
    fake_resp.status_code = 200
    fake_resp.json.return_value = {"artifacts": [{"base64": base64.b64encode(FAKE_PNG).decode("ascii")}]}

    mock_client = AsyncMock()
    mock_client.post.return_value = fake_resp
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    ref_url = f"data:image/png;base64,{base64.b64encode(FAKE_PNG).decode('ascii')}"
    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        img = await generate_image("make background snowy", image_data_url=ref_url)

    assert img.provider == "nvidia_kontext"
    assert img.model == "black-forest-labs/flux.1-kontext-dev"
    assert img.mime_type == "image/png"


@pytest.mark.asyncio
async def test_zhipu_cogview_downloads_https_image():
    fake_settings = _blank_settings(image_provider="zhipu", zhipu_api_key="zp-test")

    post_resp = MagicMock()
    post_resp.status_code = 200
    post_resp.json.return_value = {"data": [{"url": "https://cdn.example.com/cogview.png"}]}

    dl_resp = MagicMock()
    dl_resp.status_code = 200
    dl_resp.content = FAKE_PNG
    dl_resp.headers = {"content-type": "image/png"}

    mock_client = AsyncMock()
    mock_client.post.return_value = post_resp
    mock_client.get.return_value = dl_resp
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        img = await generate_image("premium perfume bottle studio shot", aspect_ratio="16:9")

    assert img.provider == "zhipu"
    assert img.model == "cogview-3-flash"
    assert img.width == 1344 and img.height == 768


@pytest.mark.asyncio
async def test_aihorde_async_submit_poll_and_fetch():
    fake_settings = _blank_settings(image_provider="aihorde")

    submit_resp = MagicMock()
    submit_resp.status_code = 202
    submit_resp.json.return_value = {"id": "job-123456-abcdef"}

    check_resp = MagicMock()
    check_resp.status_code = 200
    check_resp.json.return_value = {"done": True, "faulted": False}

    status_resp = MagicMock()
    status_resp.status_code = 200
    status_resp.json.return_value = {
        "generations": [{"img": base64.b64encode(FAKE_JPEG).decode("ascii"), "model": "Deliberate"}]
    }

    mock_client = AsyncMock()
    mock_client.post.return_value = submit_resp
    mock_client.get.side_effect = [check_resp, status_resp]
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch("app.services.image_gen.asyncio.sleep", new_callable=AsyncMock),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        img = await generate_image("photoreal mountain lake", aspect_ratio="1:1")

    assert img.provider == "aihorde"
    assert img.model == "Deliberate"
    assert img.width == 512 and img.height == 512
    assert mock_client.post.call_args.kwargs["headers"]["apikey"] == "0000000000"


@pytest.mark.asyncio
async def test_replicate_flux_pro_sync_wait():
    fake_settings = _blank_settings(image_provider="replicate", replicate_api_token="r8-test")

    post_resp = MagicMock()
    post_resp.status_code = 201
    post_resp.json.return_value = {
        "id": "pred_123456",
        "status": "succeeded",
        "output": "https://replicate.delivery/test/flux.png",
    }

    dl_resp = MagicMock()
    dl_resp.status_code = 200
    dl_resp.content = FAKE_PNG
    dl_resp.headers = {"content-type": "image/png"}

    mock_client = AsyncMock()
    mock_client.post.return_value = post_resp
    mock_client.get.return_value = dl_resp
    mock_client.__aenter__.return_value = mock_client
    mock_client.__aexit__.return_value = False

    with (
        patch("app.services.image_gen.get_settings", return_value=fake_settings),
        patch("app.services.image_gen.httpx.AsyncClient", return_value=mock_client),
    ):
        img = await generate_image("luxury wristwatch macro", aspect_ratio="4:3")

    assert img.provider == "replicate"
    assert img.model == "black-forest-labs/flux-1.1-pro"
    assert mock_client.post.call_args.kwargs["headers"]["Prefer"] == "wait=50"


def test_images_api_requires_internal_secret_when_configured(monkeypatch):
    monkeypatch.setenv("INTERNAL_SERVICE_SECRET", "top-secret-internal-token")
    from app.config.settings import get_settings

    get_settings.cache_clear()
    app = create_app()
    client = TestClient(app)

    r1 = client.get("/internal/v1/images/providers")
    assert r1.status_code == 403

    r2 = client.get(
        "/internal/v1/images/providers",
        headers={"X-Internal-Secret": "top-secret-internal-token"},
    )
    assert r2.status_code == 200
    assert len(r2.json()["data"]) == 12

    r3 = client.post(
        "/internal/v1/images/generate",
        headers={"X-Internal-Secret": "top-secret-internal-token"},
        json={"prompt": ""},
    )
    assert r3.status_code == 422
    get_settings.cache_clear()
