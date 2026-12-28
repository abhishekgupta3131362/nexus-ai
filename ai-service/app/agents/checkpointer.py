"""Durable PostgreSQL LangGraph BaseCheckpointSaver using existing SQLAlchemy engine.

Supports real LangGraph interrupt() / Command(resume=...) pause & resume across process restarts,
with strict organization_id scoping on checkpoints.
"""

from __future__ import annotations

import logging
from typing import Any, AsyncIterator, Dict, Iterator, List, Optional, Sequence, Tuple

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import (
    BaseCheckpointSaver,
    ChannelVersions,
    Checkpoint,
    CheckpointMetadata,
    CheckpointTuple,
    get_checkpoint_id,
    get_checkpoint_metadata,
)
from sqlalchemy import text

from app.core.database import get_engine

logger = logging.getLogger(__name__)


class PostgresCheckpointSaver(BaseCheckpointSaver):
    """Persists LangGraph checkpoints & pending writes into Neon PostgreSQL."""

    def _serialize(self, value: Any) -> Tuple[str, bytes]:
        serde_type, blob = self.serde.dumps_typed(value)
        return serde_type, bytes(blob)

    def _deserialize(self, serde_type: str, blob: Any) -> Any:
        raw = bytes(blob) if not isinstance(blob, (bytes, bytearray)) else bytes(blob)
        return self.serde.loads_typed((serde_type, raw))

    def get_tuple(self, config: RunnableConfig) -> Optional[CheckpointTuple]:
        configurable = config.get("configurable", {})
        thread_id = configurable.get("thread_id")
        if not thread_id:
            return None
        checkpoint_ns = configurable.get("checkpoint_ns", "")
        checkpoint_id = get_checkpoint_id(config)
        org_id = configurable.get("organization_id")

        org_filter = (
            "AND (organization_id IS NULL OR organization_id = CAST(:org_id AS uuid))"
            if org_id
            else ""
        )
        params: Dict[str, Any] = {"tid": thread_id, "ns": checkpoint_ns}
        if org_id:
            params["org_id"] = org_id

        engine = get_engine()
        with engine.connect() as conn:
            if checkpoint_id:
                params["cid"] = checkpoint_id
                row = conn.execute(
                    text(
                        f"""
                        SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
                               serde_type, checkpoint_blob, metadata_blob
                        FROM langgraph_checkpoints
                        WHERE thread_id = :tid AND checkpoint_ns = :ns AND checkpoint_id = :cid
                          {org_filter}
                        LIMIT 1
                        """
                    ),
                    params,
                ).mappings().first()
            else:
                row = conn.execute(
                    text(
                        f"""
                        SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
                               serde_type, checkpoint_blob, metadata_blob
                        FROM langgraph_checkpoints
                        WHERE thread_id = :tid AND checkpoint_ns = :ns
                          {org_filter}
                        ORDER BY checkpoint_id DESC
                        LIMIT 1
                        """
                    ),
                    params,
                ).mappings().first()

            if not row:
                return None

            write_rows = conn.execute(
                text(
                    """
                    SELECT task_id, channel, serde_type, value_blob
                    FROM langgraph_checkpoint_writes
                    WHERE thread_id = :tid AND checkpoint_ns = :ns AND checkpoint_id = :cid
                    ORDER BY task_id ASC, idx ASC
                    """
                ),
                {"tid": row["thread_id"], "ns": row["checkpoint_ns"], "cid": row["checkpoint_id"]},
            ).mappings().all()

        checkpoint: Checkpoint = self._deserialize(row["serde_type"], row["checkpoint_blob"])
        if row["metadata_blob"]:
            raw_meta = bytes(row["metadata_blob"])
            try:
                import json as _json
                metadata: CheckpointMetadata = _json.loads(raw_meta.decode("utf-8"))
            except Exception:
                metadata = self._deserialize(row["serde_type"], raw_meta)
        else:
            metadata = {}

        pending_writes: List[Tuple[str, str, Any]] = [
            (w["task_id"], w["channel"], self._deserialize(w["serde_type"], w["value_blob"]))
            for w in write_rows
        ]

        parent_config: Optional[RunnableConfig] = (
            {
                "configurable": {
                    "thread_id": row["thread_id"],
                    "checkpoint_ns": row["checkpoint_ns"],
                    "checkpoint_id": row["parent_checkpoint_id"],
                }
            }
            if row["parent_checkpoint_id"]
            else None
        )

        return CheckpointTuple(
            config={
                "configurable": {
                    "thread_id": row["thread_id"],
                    "checkpoint_ns": row["checkpoint_ns"],
                    "checkpoint_id": row["checkpoint_id"],
                }
            },
            checkpoint=checkpoint,
            metadata=metadata,
            parent_config=parent_config,
            pending_writes=pending_writes,
        )

    def put(
        self,
        config: RunnableConfig,
        checkpoint: Checkpoint,
        metadata: CheckpointMetadata,
        new_versions: ChannelVersions,
    ) -> RunnableConfig:
        configurable = config.get("configurable", {})
        thread_id = str(configurable["thread_id"])
        checkpoint_ns = str(configurable.get("checkpoint_ns", ""))
        parent_checkpoint_id = configurable.get("checkpoint_id")
        org_id = configurable.get("organization_id")

        import json as _json
        ckpt_id = str(checkpoint["id"])
        ckpt_type, ckpt_blob = self._serialize(checkpoint)
        meta_obj = get_checkpoint_metadata(config, metadata)
        meta_blob = _json.dumps(meta_obj, default=str).encode("utf-8")

        engine = get_engine()
        with engine.begin() as conn:
            conn.execute(
                text(
                    """
                    INSERT INTO langgraph_checkpoints (
                        thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
                        organization_id, serde_type, checkpoint_blob, metadata_blob
                    ) VALUES (
                        :tid, :ns, :cid, :pid,
                        CAST(:org_id AS uuid), :stype, :cblob, :mblob
                    )
                    ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id) DO UPDATE SET
                        checkpoint_blob = EXCLUDED.checkpoint_blob,
                        metadata_blob = EXCLUDED.metadata_blob
                    """
                ),
                {
                    "tid": thread_id,
                    "ns": checkpoint_ns,
                    "cid": ckpt_id,
                    "pid": parent_checkpoint_id,
                    "org_id": org_id,
                    "stype": ckpt_type,
                    "cblob": ckpt_blob,
                    "mblob": meta_blob,
                },
            )

        return {
            "configurable": {
                "thread_id": thread_id,
                "checkpoint_ns": checkpoint_ns,
                "checkpoint_id": ckpt_id,
                **({"organization_id": org_id} if org_id else {}),
            }
        }

    def put_writes(
        self,
        config: RunnableConfig,
        writes: Sequence[Tuple[str, Any]],
        task_id: str,
        task_path: str = "",
    ) -> None:
        configurable = config.get("configurable", {})
        thread_id = str(configurable["thread_id"])
        checkpoint_ns = str(configurable.get("checkpoint_ns", ""))
        checkpoint_id = str(configurable["checkpoint_id"])

        if not writes:
            return

        engine = get_engine()
        with engine.begin() as conn:
            for idx, (channel, value) in enumerate(writes):
                stype, vblob = self._serialize(value)
                conn.execute(
                    text(
                        """
                        INSERT INTO langgraph_checkpoint_writes (
                            thread_id, checkpoint_ns, checkpoint_id, task_id, idx,
                            channel, serde_type, value_blob
                        ) VALUES (
                            :tid, :ns, :cid, :task_id, :idx, :channel, :stype, :vblob
                        )
                        ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id, task_id, idx) DO UPDATE SET
                            channel = EXCLUDED.channel,
                            serde_type = EXCLUDED.serde_type,
                            value_blob = EXCLUDED.value_blob
                        """
                    ),
                    {
                        "tid": thread_id,
                        "ns": checkpoint_ns,
                        "cid": checkpoint_id,
                        "task_id": task_id,
                        "idx": idx,
                        "channel": channel,
                        "stype": stype,
                        "vblob": vblob,
                    },
                )

    def list(
        self,
        config: Optional[RunnableConfig],
        *,
        filter: Optional[Dict[str, Any]] = None,
        before: Optional[RunnableConfig] = None,
        limit: Optional[int] = None,
    ) -> Iterator[CheckpointTuple]:
        if not config:
            return
        configurable = config.get("configurable", {})
        thread_id = configurable.get("thread_id")
        if not thread_id:
            return
        checkpoint_ns = configurable.get("checkpoint_ns", "")
        org_id = configurable.get("organization_id")
        before_id = get_checkpoint_id(before) if before else None
        lim = int(limit) if limit is not None else 20

        org_filter = (
            "AND (organization_id IS NULL OR organization_id = CAST(:org_id AS uuid))"
            if org_id
            else ""
        )
        before_filter = "AND checkpoint_id < :before_id" if before_id else ""
        params: Dict[str, Any] = {"tid": thread_id, "ns": checkpoint_ns, "lim": lim}
        if org_id:
            params["org_id"] = org_id
        if before_id:
            params["before_id"] = before_id

        engine = get_engine()
        with engine.connect() as conn:
            rows = conn.execute(
                text(
                    f"""
                    SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id,
                           serde_type, checkpoint_blob, metadata_blob
                    FROM langgraph_checkpoints
                    WHERE thread_id = :tid AND checkpoint_ns = :ns
                      {org_filter}
                      {before_filter}
                    ORDER BY checkpoint_id DESC
                    LIMIT :lim
                    """
                ),
                params,
            ).mappings().all()

        import json as _json
        for row in rows:
            checkpoint = self._deserialize(row["serde_type"], row["checkpoint_blob"])
            if row["metadata_blob"]:
                try:
                    metadata = _json.loads(bytes(row["metadata_blob"]).decode("utf-8"))
                except Exception:
                    metadata = self._deserialize(row["serde_type"], row["metadata_blob"])
            else:
                metadata = {}
            yield CheckpointTuple(
                config={
                    "configurable": {
                        "thread_id": row["thread_id"],
                        "checkpoint_ns": row["checkpoint_ns"],
                        "checkpoint_id": row["checkpoint_id"],
                    }
                },
                checkpoint=checkpoint,
                metadata=metadata,
                parent_config=(
                    {
                        "configurable": {
                            "thread_id": row["thread_id"],
                            "checkpoint_ns": row["checkpoint_ns"],
                            "checkpoint_id": row["parent_checkpoint_id"],
                        }
                    }
                    if row["parent_checkpoint_id"]
                    else None
                ),
                pending_writes=[],
            )

    def delete_thread(self, thread_id: str) -> None:
        engine = get_engine()
        with engine.begin() as conn:
            conn.execute(text("DELETE FROM langgraph_checkpoint_writes WHERE thread_id = :tid"), {"tid": thread_id})
            conn.execute(text("DELETE FROM langgraph_checkpoints WHERE thread_id = :tid"), {"tid": thread_id})

    async def aget_tuple(self, config: RunnableConfig) -> Optional[CheckpointTuple]:
        return self.get_tuple(config)

    async def aput(
        self,
        config: RunnableConfig,
        checkpoint: Checkpoint,
        metadata: CheckpointMetadata,
        new_versions: ChannelVersions,
    ) -> RunnableConfig:
        return self.put(config, checkpoint, metadata, new_versions)

    async def aput_writes(
        self,
        config: RunnableConfig,
        writes: Sequence[Tuple[str, Any]],
        task_id: str,
        task_path: str = "",
    ) -> None:
        self.put_writes(config, writes, task_id, task_path)

    async def alist(
        self,
        config: Optional[RunnableConfig],
        *,
        filter: Optional[Dict[str, Any]] = None,
        before: Optional[RunnableConfig] = None,
        limit: Optional[int] = None,
    ) -> AsyncIterator[CheckpointTuple]:
        for item in self.list(config, filter=filter, before=before, limit=limit):
            yield item

    async def adelete_thread(self, thread_id: str) -> None:
        self.delete_thread(thread_id)
