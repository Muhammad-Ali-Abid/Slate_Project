"""
Redis Caching & Persistent File Storage (Neon PostgreSQL + Redis + Optional Vercel Blob) for Slate.
"""
import os
import json
import base64
from typing import Any, Optional

from dotenv import load_dotenv

load_dotenv()

try:
    import redis
except ImportError:
    redis = None

_redis_client = None


def get_redis():
    """Returns a lazy singleton Redis client if STORAGE_REDIS_URL is configured."""
    global _redis_client
    if _redis_client is not None:
        return _redis_client
    url = os.environ.get("STORAGE_REDIS_URL") or os.environ.get("REDIS_URL")
    if not url or not redis:
        return None
    try:
        client = redis.from_url(url, decode_responses=True, socket_connect_timeout=3, socket_timeout=3)
        client.ping()
        _redis_client = client
        return _redis_client
    except Exception:
        return None


def cache_get(key: str) -> Optional[Any]:
    """Fetches a JSON-serialized value from Redis."""
    r = get_redis()
    if not r:
        return None
    try:
        raw = r.get(f"slate:{key}")
        return json.loads(raw) if raw is not None else None
    except Exception:
        return None


def cache_set(key: str, value: Any, ttl: int = 120) -> None:
    """Stores a JSON-serializable value in Redis with TTL."""
    r = get_redis()
    if not r:
        return
    try:
        r.setex(f"slate:{key}", ttl, json.dumps(value, default=str))
    except Exception:
        pass


def cache_delete(key: str) -> None:
    """Deletes a specific key from Redis."""
    r = get_redis()
    if not r:
        return
    try:
        r.delete(f"slate:{key}")
    except Exception:
        pass


def cache_invalidate_prefix(prefix: str) -> None:
    """Deletes all Redis keys matching slate:{prefix}*."""
    r = get_redis()
    if not r:
        return
    try:
        keys = list(r.scan_iter(match=f"slate:{prefix}*", count=200))
        if keys:
            r.delete(*keys)
    except Exception:
        pass


def save_file_bytes(file_key: str, filename: str, content_type: str, data: bytes, db_conn=None) -> str:
    """
    Persists file bytes in Neon PostgreSQL `stored_files` and caches small files in Redis.
    Works reliably on Vercel serverless without relying on ephemeral /tmp storage.
    """
    import database

    close_conn = False
    if db_conn is None:
        db_conn = database.get_db()
        close_conn = True

    try:
        cur = db_conn.cursor()
        b64_data = base64.b64encode(data).decode("ascii")
        cur.execute("""
            INSERT INTO stored_files (file_key, filename, content_type, size_bytes, data_b64)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (file_key) DO UPDATE SET
                filename = EXCLUDED.filename,
                content_type = EXCLUDED.content_type,
                size_bytes = EXCLUDED.size_bytes,
                data_b64 = EXCLUDED.data_b64
        """, (file_key, filename, content_type, len(data), b64_data))
        if close_conn:
            db_conn.commit()
    finally:
        if close_conn:
            db_conn.close()

    if len(data) <= 2 * 1024 * 1024:
        cache_set(f"file:{file_key}", {"filename": filename, "content_type": content_type, "b64": b64_data}, ttl=600)
    return file_key


def load_file_bytes(file_key: str, db_conn=None) -> Optional[dict]:
    """Loads persisted file bytes + metadata from Redis cache or Neon PostgreSQL."""
    cached = cache_get(f"file:{file_key}")
    if cached and cached.get("b64"):
        return {
            "filename": cached["filename"],
            "content_type": cached["content_type"],
            "data": base64.b64decode(cached["b64"]),
        }

    import database
    close_conn = False
    if db_conn is None:
        db_conn = database.get_db()
        close_conn = True

    try:
        cur = db_conn.cursor()
        cur.execute("SELECT filename, content_type, data_b64 FROM stored_files WHERE file_key = ?", (file_key,))
        row = cur.fetchone()
        if not row:
            return None
        b64_data = row["data_b64"]
        if len(b64_data) <= 3 * 1024 * 1024:
            cache_set(f"file:{file_key}", {"filename": row["filename"], "content_type": row["content_type"], "b64": b64_data}, ttl=600)
        return {
            "filename": row["filename"],
            "content_type": row["content_type"],
            "data": base64.b64decode(b64_data),
        }
    finally:
        if close_conn:
            db_conn.close()
