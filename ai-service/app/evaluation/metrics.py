"""Standard IR & citation metrics (Recall@K, Precision@K, MRR, NDCG, Citation Coverage)."""

from __future__ import annotations

import math
from typing import Iterable, List, Sequence


def recall_at_k(retrieved_ids: Sequence[str], relevant_ids: Iterable[str], k: int) -> float:
    rel = set(relevant_ids)
    if not rel:
        return 0.0
    hits = len(set(retrieved_ids[:k]) & rel)
    return hits / len(rel)


def precision_at_k(retrieved_ids: Sequence[str], relevant_ids: Iterable[str], k: int) -> float:
    if k <= 0:
        return 0.0
    rel = set(relevant_ids)
    top = retrieved_ids[:k]
    if not top:
        return 0.0
    hits = sum(1 for item in top if item in rel)
    return hits / len(top)


def mean_reciprocal_rank(retrieved_ids: Sequence[str], relevant_ids: Iterable[str]) -> float:
    rel = set(relevant_ids)
    for rank, item in enumerate(retrieved_ids, start=1):
        if item in rel:
            return 1.0 / rank
    return 0.0


def ndcg_at_k(retrieved_ids: Sequence[str], relevant_ids: Iterable[str], k: int) -> float:
    rel = set(relevant_ids)
    if not rel or k <= 0:
        return 0.0
    dcg = 0.0
    for rank, item in enumerate(retrieved_ids[:k], start=1):
        if item in rel:
            dcg += 1.0 / math.log2(rank + 1)
    ideal_hits = min(len(rel), k)
    idcg = sum(1.0 / math.log2(r + 1) for r in range(1, ideal_hits + 1))
    return dcg / idcg if idcg > 0 else 0.0


def citation_validity_rate(cited_indices: Sequence[int], max_retrieved_index: int) -> float:
    if not cited_indices:
        return 1.0
    valid = sum(1 for idx in cited_indices if 1 <= idx <= max_retrieved_index)
    return valid / len(cited_indices)
