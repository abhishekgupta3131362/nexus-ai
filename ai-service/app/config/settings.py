from functools import lru_cache
from typing import List

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    ai_service_env: str = Field(default="development")
    ai_service_host: str = Field(default="0.0.0.0")
    ai_service_port: int = Field(default=8000, ge=1, le=65535)
    ai_log_level: str = Field(default="INFO")
    ai_cors_origins: str = Field(default="http://localhost:4000")

    ai_database_url: str = Field(
        ...,
        description="SQLAlchemy PostgreSQL connection URI (postgresql+psycopg://...)",
    )
    ai_redis_url: str = Field(
        ...,
        description="Redis connection URI for caching/state",
    )
    celery_broker_url: str = Field(
        ...,
        description="Redis broker URI for Celery",
    )
    celery_result_backend: str = Field(
        ...,
        description="Redis result backend URI for Celery",
    )

    db_pool_size: int = Field(default=10, ge=1, le=100)
    db_max_overflow: int = Field(default=20, ge=0, le=100)

    # Phase 4 storage & processing configuration
    storage_provider: str = Field(default="local")
    local_storage_path: str = Field(default="../backend/storage_data")
    s3_endpoint: str = Field(default="")
    s3_region: str = Field(default="us-east-1")
    s3_bucket: str = Field(default="nexus-ai-documents")
    s3_access_key_id: str = Field(default="")
    s3_secret_access_key: str = Field(default="")
    internal_service_secret: str = Field(default="")
    celery_max_retries: int = Field(default=3, ge=0, le=10)

    # Provider keys & Phase 6 LLM configuration
    llm_provider: str = Field(default="auto")
    llm_model: str = Field(default="")
    llm_temperature: float = Field(default=0.2, ge=0.0, le=2.0)
    llm_max_tokens: int = Field(default=4096, ge=64, le=16384)
    grounding_allow_general_knowledge: bool = Field(default=True)
    openai_api_key: str = Field(default="")
    gemini_api_key: str = Field(default="")
    xai_api_key: str = Field(default="")
    grok_api_key: str = Field(default="")
    groq_api_key: str = Field(default="")
    grok_base_url: str = Field(default="https://api.groq.com/openai/v1")
    grok_model: str = Field(default="openai/gpt-oss-120b")
    openrouter_api_key: str = Field(default="")
    openrouter_model: str = Field(default="openrouter/free")
    openrouter_image_model: str = Field(default="black-forest-labs/flux.1-schnell")
    openrouter_site_url: str = Field(default="https://nexus-ai-frontend-haen.onrender.com")
    nvidia_api_key: str = Field(default="")
    nvidia_base_url: str = Field(default="https://integrate.api.nvidia.com/v1")
    nvidia_model: str = Field(default="nvidia/nemotron-3.5-super-vl-120b-a12b")
    kimi_api_key: str = Field(default="")
    kimi_base_url: str = Field(default="https://integrate.api.nvidia.com/v1")
    kimi_model: str = Field(default="moonshotai/kimi-k3.1-pro")
    image_provider: str = Field(default="auto")
    image_model: str = Field(default="")
    nvidia_image_sd35_model: str = Field(default="stabilityai/stable-diffusion-3.5-large")
    nvidia_image_kontext_model: str = Field(default="black-forest-labs/flux.1-kontext-dev")
    zhipu_api_key: str = Field(default="")
    zhipu_base_url: str = Field(default="https://open.bigmodel.cn/api/paas/v4")
    zhipu_image_model: str = Field(default="cogview-3-flash")
    ai_horde_api_key: str = Field(default="")
    ai_horde_model: str = Field(default="Deliberate")
    replicate_api_token: str = Field(default="")
    replicate_image_model: str = Field(default="black-forest-labs/flux-1.1-pro")
    cloudflare_account_id: str = Field(default="")
    cloudflare_api_token: str = Field(default="")
    cf_account_id: str = Field(default="")
    cf_api_token: str = Field(default="")
    hf_token: str = Field(default="")
    pollinations_api_key: str = Field(default="")
    langfuse_public_key: str = Field(default="")
    langfuse_secret_key: str = Field(default="")
    langfuse_host: str = Field(default="https://cloud.langfuse.com")

    @property
    def cors_origins_list(self) -> List[str]:
        return [origin.strip() for origin in self.ai_cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
