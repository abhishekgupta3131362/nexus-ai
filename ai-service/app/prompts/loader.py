"""Centralized prompt template loader with caching."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

PROMPTS_DIR = Path(__file__).resolve().parent


@lru_cache(maxsize=32)
def load_prompt(relative_path: str) -> str:
    path = (PROMPTS_DIR / relative_path).resolve()
    if PROMPTS_DIR not in path.parents or not path.exists():
        raise FileNotFoundError(f"Prompt template not found: {relative_path}")
    return path.read_text(encoding="utf-8").strip()


def render_prompt(relative_path: str, **kwargs: object) -> str:
    template = load_prompt(relative_path)
    return template.format(**kwargs)
