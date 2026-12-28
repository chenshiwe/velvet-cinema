#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Velvet Cinema · 午夜私人放映厅
纯 Python 标准库 + SQLite + FFmpeg 本地影音策展服务。
严格只读访问媒体目录，绝不修改原文件；所有封面缓存与观影手账保存在本地 data/ 目录。
"""

import ctypes
import hashlib
import json
import mimetypes
import os
import random
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from qr_svg import make_qr_svg

# ---------------------------------------------------------------------------
# Paths & Configuration
# ---------------------------------------------------------------------------
BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = BASE_DIR / "data"
THUMB_DIR = DATA_DIR / "thumbs"
DB_PATH = DATA_DIR / "cinema.db"
CONFIG_PATH = DATA_DIR / "config.json"

VIDEO_EXTS = {".mp4", ".m4v", ".webm", ".mov", ".mkv", ".avi", ".wmv", ".flv", ".ts"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}

DEFAULT_CONFIG = {
    "media_root": "",
    "host": "127.0.0.1",
    "port": 8765,
    "lan_port": 8766,
}

# Dynamic LAN Mobile Server state (default OFF for privacy)
LAN_LOCK = threading.Lock()
LAN_STATE: dict = {
    "enabled": False,
    "port": 8766,
    "pin": "",
    "active_ip": "",
    "server": None,
    "thread": None,
}

DEFAULT_TAGS = [
    ("深夜微醺", "#d8b370"),
    ("节奏燃向", "#e06d53"),
    ("画面惊艳", "#7cb7b8"),
    ("轻松解压", "#8ab87a"),
    ("经典重温", "#c98bb9"),
    ("私藏心头好", "#e29578"),
]

FOLDER_CODE_RE = re.compile(r"^(\d{1,4})[_\-\s\.]+(.+)$")

FFMPEG_BIN = shutil.which("ffmpeg") or "ffmpeg"
FFPROBE_BIN = shutil.which("ffprobe") or "ffprobe"

# Concurrency controls for on-demand thumbnail & ffprobe extraction
THUMB_SEMAPHORE = threading.Semaphore(4)
THUMB_LOCKS_GUARD = threading.Lock()
THUMB_LOCKS: dict[int, threading.Lock] = {}

# Background prewarm state
PREWARM_LOCK = threading.Lock()
PREWARM_STATE = {
    "running": False,
    "total": 0,
    "done": 0,
    "failed": 0,
    "collection": "",
    "stop_requested": False,
}

# Scan state
SCAN_LOCK = threading.Lock()
LAST_SCAN_INFO = {
    "last_scan_at": None,
    "added": 0,
    "updated": 0,
    "missing": 0,
    "total": 0,
    "elapsed_ms": 0,
}


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    THUMB_DIR.mkdir(parents=True, exist_ok=True)


def resolve_media_root(cfg: dict) -> str:
    configured = (cfg.get("media_root") or "").strip()
    if configured and Path(configured).exists():
        return configured
    # Auto-adapt if external drive letter changed (e.g. drive moved to another PC)
    if configured:
        folder_name = Path(configured).name
        if folder_name:
            sibling = BASE_DIR.parent / folder_name
            if sibling.exists() and sibling.is_dir():
                cfg["media_root"] = str(sibling)
                save_config(cfg)
                return str(sibling)
    return configured


def load_config() -> dict:
    ensure_dirs()
    cfg = dict(DEFAULT_CONFIG)
    if CONFIG_PATH.exists():
        try:
            with CONFIG_PATH.open("r", encoding="utf-8") as f:
                user_cfg = json.load(f)
            if isinstance(user_cfg, dict):
                cfg.update(user_cfg)
        except Exception:
            pass
    else:
        cfg["media_root"] = resolve_media_root(cfg)
        save_config(cfg)
    cfg["media_root"] = resolve_media_root(cfg)
    return cfg


def save_config(cfg: dict) -> None:
    ensure_dirs()
    with CONFIG_PATH.open("w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)


# ---------------------------------------------------------------------------
# Database Layer (SQLite WAL)
# ---------------------------------------------------------------------------
def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), timeout=30, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    ensure_dirs()
    conn = get_db()
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS videos (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                rel_path TEXT UNIQUE NOT NULL,
                abs_path TEXT NOT NULL,
                filename TEXT NOT NULL,
                title TEXT NOT NULL,
                folder_raw TEXT NOT NULL,
                folder_code TEXT NOT NULL DEFAULT '',
                collection_name TEXT NOT NULL,
                subfolder TEXT NOT NULL DEFAULT '',
                size_bytes INTEGER NOT NULL DEFAULT 0,
                mtime REAL NOT NULL DEFAULT 0,
                duration REAL NOT NULL DEFAULT 0,
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0,
                watched_count INTEGER NOT NULL DEFAULT 0,
                last_watched_at TEXT,
                rating INTEGER NOT NULL DEFAULT 0,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                note TEXT NOT NULL DEFAULT '',
                custom_thumb_ts REAL,
                thumb_version INTEGER NOT NULL DEFAULT 1,
                added_at TEXT NOT NULL,
                missing INTEGER NOT NULL DEFAULT 0
            );

            CREATE INDEX IF NOT EXISTS idx_videos_folder ON videos(folder_raw);
            CREATE INDEX IF NOT EXISTS idx_videos_collection ON videos(collection_name);
            CREATE INDEX IF NOT EXISTS idx_videos_watched ON videos(watched_count, last_watched_at);
            CREATE INDEX IF NOT EXISTS idx_videos_fav ON videos(is_favorite, rating);
            CREATE INDEX IF NOT EXISTS idx_videos_missing ON videos(missing);

            CREATE TABLE IF NOT EXISTS tags (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT UNIQUE NOT NULL,
                color TEXT NOT NULL DEFAULT '#d8b370'
            );

            CREATE TABLE IF NOT EXISTS video_tags (
                video_id INTEGER NOT NULL,
                tag_id INTEGER NOT NULL,
                PRIMARY KEY (video_id, tag_id),
                FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
                FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS bookmarks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                video_id INTEGER NOT NULL,
                time_sec REAL NOT NULL,
                label TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_bookmarks_video ON bookmarks(video_id, time_sec);

            CREATE TABLE IF NOT EXISTS watch_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                video_id INTEGER NOT NULL,
                watched_at TEXT NOT NULL,
                FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_history_time ON watch_history(watched_at DESC);
            """
        )
        # Safe schema migration for existing DB: add ctime (placed time) & placed_month
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(videos)").fetchall()}
        if "ctime" not in cols:
            conn.execute("ALTER TABLE videos ADD COLUMN ctime REAL NOT NULL DEFAULT 0")
        if "placed_month" not in cols:
            conn.execute("ALTER TABLE videos ADD COLUMN placed_month TEXT NOT NULL DEFAULT ''")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_videos_ctime ON videos(ctime DESC)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_videos_month ON videos(placed_month)")
        # Seed default mood tags if table is empty
        cur = conn.execute("SELECT COUNT(*) FROM tags")
        if cur.fetchone()[0] == 0:
            conn.executemany(
                "INSERT OR IGNORE INTO tags (name, color) VALUES (?, ?)",
                DEFAULT_TAGS,
            )
        conn.commit()
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Directory Scanner (Strictly Read-Only on Media Root)
# ---------------------------------------------------------------------------
def parse_folder_name(raw_name: str) -> tuple[str, str]:
    m = FOLDER_CODE_RE.match(raw_name.strip())
    if m:
        return m.group(1), m.group(2).strip()
    return "", raw_name.strip()


def clean_video_title(filename: str) -> str:
    stem = Path(filename).stem
    return stem.strip() or filename


def scan_library(media_root: str | None = None) -> dict:
    with SCAN_LOCK:
        t0 = time.perf_counter()
        cfg = load_config()
        root_str = (media_root if media_root is not None else cfg.get("media_root", "")).strip()
        if not root_str:
            return {
                "ok": False,
                "error": "尚未设置视频文件夹，请在页面右上角「⚙️ 设置」中填写你的本地视频目录路径并点击保存扫描。",
                "media_root": "",
            }
        root_path = Path(root_str)

        if not root_path.exists() or not root_path.is_dir():
            return {
                "ok": False,
                "error": f"媒体目录不存在或无法访问：{root_str}",
                "media_root": root_str,
            }

        now_iso = datetime.now().isoformat(timespec="seconds")
        found_rel_paths: set[str] = set()
        scanned_rows: list[tuple] = []

        # Fast recursive walk using os.walk
        root_norm = os.path.normpath(str(root_path))
        for dirpath, dirnames, filenames in os.walk(root_norm):
            # Skip hidden/system folders
            dirnames[:] = [
                d for d in dirnames
                if not d.startswith(".") and d not in {"$RECYCLE.BIN", "System Volume Information"}
            ]
            for fname in filenames:
                ext = os.path.splitext(fname)[1].lower()
                if ext not in VIDEO_EXTS:
                    continue
                abs_p = os.path.join(dirpath, fname)
                rel_p = os.path.relpath(abs_p, root_norm)
                parts = Path(rel_p).parts
                if len(parts) == 1:
                    folder_raw = "未分类"
                    folder_code = ""
                    collection_name = "未分类"
                    subfolder = ""
                else:
                    folder_raw = parts[0]
                    folder_code, collection_name = parse_folder_name(folder_raw)
                    subfolder = "/".join(parts[1:-1]) if len(parts) > 2 else ""

                try:
                    st = os.stat(abs_p)
                    size_bytes = st.st_size
                    mtime = st.st_mtime
                    ctime = getattr(st, "st_birthtime", st.st_ctime) or mtime
                except OSError:
                    size_bytes = 0
                    mtime = 0.0
                    ctime = 0.0

                placed_month = ""
                if ctime > 0:
                    try:
                        placed_month = datetime.fromtimestamp(ctime).strftime("%Y-%m")
                    except (OSError, OverflowError, ValueError):
                        placed_month = ""

                found_rel_paths.add(rel_p)
                scanned_rows.append(
                    (
                        rel_p,
                        abs_p,
                        fname,
                        clean_video_title(fname),
                        folder_raw,
                        folder_code,
                        collection_name,
                        subfolder,
                        size_bytes,
                        mtime,
                        ctime,
                        placed_month,
                        now_iso,
                    )
                )

        conn = get_db()
        added = 0
        updated = 0
        missing_count = 0
        try:
            existing = {
                row["rel_path"]: (
                    row["id"],
                    row["abs_path"],
                    row["size_bytes"],
                    row["mtime"],
                    row["ctime"],
                    row["placed_month"],
                    row["missing"],
                )
                for row in conn.execute(
                    "SELECT id, rel_path, abs_path, size_bytes, mtime, ctime, placed_month, missing FROM videos"
                )
            }

            to_insert = []
            to_update = []
            for row in scanned_rows:
                rel_p = row[0]
                if rel_p not in existing:
                    to_insert.append(row)
                else:
                    vid_id, old_abs, old_size, old_mtime, old_ctime, old_pm, old_missing = existing[rel_p]
                    if (
                        old_abs != row[1]
                        or old_size != row[8]
                        or abs(old_mtime - row[9]) > 1.0
                        or abs((old_ctime or 0.0) - row[10]) > 1.0
                        or (old_pm or "") != row[11]
                        or old_missing == 1
                    ):
                        to_update.append(
                            (row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8], row[9], row[10], row[11], vid_id)
                        )

            if to_insert:
                conn.executemany(
                    """
                    INSERT INTO videos (
                        rel_path, abs_path, filename, title,
                        folder_raw, folder_code, collection_name, subfolder,
                        size_bytes, mtime, ctime, placed_month, added_at, missing
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
                    """,
                    to_insert,
                )
                added = len(to_insert)

            if to_update:
                conn.executemany(
                    """
                    UPDATE videos
                    SET abs_path=?, filename=?, title=?, folder_raw=?, folder_code=?,
                        collection_name=?, subfolder=?, size_bytes=?, mtime=?, ctime=?, placed_month=?, missing=0
                    WHERE id=?
                    """,
                    to_update,
                )
                updated = len(to_update)

            # Mark missing files instead of deleting so journal notes are never lost
            missing_ids = [
                (vid_id,)
                for rel_p, (vid_id, _, _, _, _, _, old_missing) in existing.items()
                if rel_p not in found_rel_paths and old_missing == 0
            ]
            if missing_ids:
                conn.executemany("UPDATE videos SET missing=1 WHERE id=?", missing_ids)
                missing_count = len(missing_ids)

            conn.commit()
            total = conn.execute("SELECT COUNT(*) FROM videos WHERE missing=0").fetchone()[0]
        finally:
            conn.close()

        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        LAST_SCAN_INFO.update(
            {
                "last_scan_at": now_iso,
                "added": added,
                "updated": updated,
                "missing": missing_count,
                "total": total,
                "elapsed_ms": elapsed_ms,
            }
        )
        return {"ok": True, **LAST_SCAN_INFO, "media_root": root_str}


# ---------------------------------------------------------------------------
# FFprobe & Thumbnail Extraction (Lazy + Disk Cache)
# ---------------------------------------------------------------------------
def get_thumb_lock(video_id: int) -> threading.Lock:
    with THUMB_LOCKS_GUARD:
        lock = THUMB_LOCKS.get(video_id)
        if lock is None:
            lock = threading.Lock()
            THUMB_LOCKS[video_id] = lock
        return lock


def thumb_cache_path(video_id: int) -> Path:
    return THUMB_DIR / f"{video_id}.jpg"


def probe_video_meta(abs_path: str) -> tuple[float, int, int]:
    """Use ffprobe to retrieve (duration_sec, width, height)."""
    cmd = [
        FFPROBE_BIN,
        "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=width,height:format=duration",
        "-of", "json",
        abs_path,
    ]
    try:
        res = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=10,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if res.returncode != 0:
            return 0.0, 0, 0
        data = json.loads(res.stdout.decode("utf-8", errors="ignore"))
        duration = 0.0
        fmt = data.get("format") or {}
        if fmt.get("duration"):
            try:
                duration = float(fmt["duration"])
            except (TypeError, ValueError):
                duration = 0.0
        width = 0
        height = 0
        streams = data.get("streams") or []
        if streams:
            width = int(streams[0].get("width") or 0)
            height = int(streams[0].get("height") or 0)
        return duration, width, height
    except Exception:
        return 0.0, 0, 0


def find_companion_image(abs_path: str) -> Path | None:
    p = Path(abs_path)
    for ext in IMAGE_EXTS:
        cand = p.with_suffix(ext)
        if cand.exists() and cand.is_file():
            return cand
    return None


def extract_frame_to_jpg(abs_path: str, out_path: Path, timestamp: float) -> bool:
    tmp_path = out_path.with_suffix(".tmp.jpg")
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    for ts in [max(0.0, timestamp), 0.5, 0.0]:
        cmd = [
            FFMPEG_BIN,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-ss", f"{ts:.2f}",
            "-i", abs_path,
            "-frames:v", "1",
            "-vf", "scale='min(560,iw)':-2",
            "-q:v", "4",
            str(tmp_path),
        ]
        try:
            res = subprocess.run(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=15,
                creationflags=creationflags,
            )
            if res.returncode == 0 and tmp_path.exists() and tmp_path.stat().st_size > 800:
                tmp_path.replace(out_path)
                return True
        except Exception:
            pass
    if tmp_path.exists():
        try:
            tmp_path.unlink()
        except OSError:
            pass
    return False


def ensure_thumbnail(video_id: int, force_ts: float | None = None) -> Path | None:
    out_path = thumb_cache_path(video_id)
    if force_ts is None and out_path.exists() and out_path.stat().st_size > 800:
        return out_path

    lock = get_thumb_lock(video_id)
    with lock:
        if force_ts is None and out_path.exists() and out_path.stat().st_size > 800:
            return out_path

        conn = get_db()
        try:
            row = conn.execute(
                "SELECT id, abs_path, duration, width, height, custom_thumb_ts FROM videos WHERE id=?",
                (video_id,),
            ).fetchone()
        finally:
            conn.close()

        if not row:
            return None
        abs_path = row["abs_path"]
        if not os.path.exists(abs_path):
            return None

        # Check same-name companion cover if not forcing timestamp
        if force_ts is None and row["custom_thumb_ts"] is None:
            comp = find_companion_image(abs_path)
            if comp is not None:
                return comp

        with THUMB_SEMAPHORE:
            duration = float(row["duration"] or 0.0)
            width = int(row["width"] or 0)
            height = int(row["height"] or 0)

            if duration <= 0.0 or width == 0:
                d, w, h = probe_video_meta(abs_path)
                if d > 0 or w > 0:
                    duration, width, height = d, w, h
                    conn = get_db()
                    try:
                        conn.execute(
                            "UPDATE videos SET duration=?, width=?, height=? WHERE id=?",
                            (duration, width, height, video_id),
                        )
                        conn.commit()
                    finally:
                        conn.close()

            if force_ts is not None:
                ts = max(0.0, min(force_ts, max(0.0, duration - 0.3))) if duration > 0 else max(0.0, force_ts)
            elif row["custom_thumb_ts"] is not None:
                ts = float(row["custom_thumb_ts"])
            else:
                # Pick a clean representative moment (around 22% in, capped at 25s)
                if duration > 4.0:
                    ts = min(max(duration * 0.22, 1.5), 25.0)
                elif duration > 1.0:
                    ts = duration * 0.4
                else:
                    ts = 0.0

            ok = extract_frame_to_jpg(abs_path, out_path, ts)
            if ok and force_ts is not None:
                conn = get_db()
                try:
                    conn.execute(
                        "UPDATE videos SET custom_thumb_ts=?, thumb_version=thumb_version+1 WHERE id=?",
                        (ts, video_id),
                    )
                    conn.commit()
                finally:
                    conn.close()
            return out_path if ok else None


def start_prewarm(collection_raw: str = "") -> dict:
    with PREWARM_LOCK:
        if PREWARM_STATE["running"]:
            return {"ok": True, "already_running": True, "state": dict(PREWARM_STATE)}

        conn = get_db()
        try:
            if collection_raw:
                rows = conn.execute(
                    "SELECT id FROM videos WHERE missing=0 AND folder_raw=? ORDER BY id",
                    (collection_raw,),
                ).fetchall()
            else:
                rows = conn.execute("SELECT id FROM videos WHERE missing=0 ORDER BY id").fetchall()
        finally:
            conn.close()

        pending = [r["id"] for r in rows if not thumb_cache_path(r["id"]).exists()]
        PREWARM_STATE.update(
            {
                "running": True,
                "total": len(pending),
                "done": 0,
                "failed": 0,
                "collection": collection_raw or "全部影片",
                "stop_requested": False,
            }
        )

    def _worker():
        try:
            with ThreadPoolExecutor(max_workers=3) as pool:
                for vid_id in pending:
                    with PREWARM_LOCK:
                        if PREWARM_STATE["stop_requested"]:
                            break
                    fut = pool.submit(ensure_thumbnail, vid_id, None)
                    try:
                        res = fut.result(timeout=30)
                        with PREWARM_LOCK:
                            if res is not None:
                                PREWARM_STATE["done"] += 1
                            else:
                                PREWARM_STATE["failed"] += 1
                    except Exception:
                        with PREWARM_LOCK:
                            PREWARM_STATE["failed"] += 1
        finally:
            with PREWARM_LOCK:
                PREWARM_STATE["running"] = False

    threading.Thread(target=_worker, daemon=True).start()
    return {"ok": True, "state": dict(PREWARM_STATE)}


def stop_prewarm() -> dict:
    with PREWARM_LOCK:
        PREWARM_STATE["stop_requested"] = True
        return {"ok": True, "state": dict(PREWARM_STATE)}


# ---------------------------------------------------------------------------
# Query Helpers
# ---------------------------------------------------------------------------
def enrich_videos(conn: sqlite3.Connection, rows: list[sqlite3.Row]) -> list[dict]:
    if not rows:
        return []
    ids = [r["id"] for r in rows]
    placeholders = ",".join("?" for _ in ids)

    tag_map: dict[int, list[dict]] = {vid: [] for vid in ids}
    for tr in conn.execute(
        f"""
        SELECT vt.video_id, t.id, t.name, t.color
        FROM video_tags vt
        JOIN tags t ON t.id = vt.tag_id
        WHERE vt.video_id IN ({placeholders})
        ORDER BY t.id
        """,
        ids,
    ):
        tag_map[tr["video_id"]].append({"id": tr["id"], "name": tr["name"], "color": tr["color"]})

    bm_count_map: dict[int, int] = {vid: 0 for vid in ids}
    for br in conn.execute(
        f"SELECT video_id, COUNT(*) AS cnt FROM bookmarks WHERE video_id IN ({placeholders}) GROUP BY video_id",
        ids,
    ):
        bm_count_map[br["video_id"]] = br["cnt"]

    now = datetime.now()
    result = []
    for r in rows:
        d = dict(r)
        d["tags"] = tag_map.get(r["id"], [])
        d["bookmark_count"] = bm_count_map.get(r["id"], 0)
        d["has_cached_thumb"] = thumb_cache_path(r["id"]).exists()
        # Calculate dusty_days
        dusty_days = None
        if r["last_watched_at"]:
            try:
                dt = datetime.fromisoformat(r["last_watched_at"])
                dusty_days = max(0, (now - dt).days)
            except ValueError:
                pass
        d["dusty_days"] = dusty_days
        ct = float(d.get("ctime") or 0.0)
        if ct > 0:
            try:
                cdt = datetime.fromtimestamp(ct)
                d["placed_at"] = cdt.strftime("%Y-%m-%d %H:%M")
                d["placed_date"] = cdt.strftime("%Y-%m-%d")
                if not d.get("placed_month"):
                    d["placed_month"] = cdt.strftime("%Y-%m")
            except (OSError, OverflowError, ValueError):
                d["placed_at"] = ""
                d["placed_date"] = ""
        else:
            d["placed_at"] = ""
            d["placed_date"] = ""
        result.append(d)
    return result


def get_video_detail(video_id: int) -> dict | None:
    conn = get_db()
    try:
        row = conn.execute("SELECT * FROM videos WHERE id=?", (video_id,)).fetchone()
        if not row:
            return None
        item = enrich_videos(conn, [row])[0]
        bms = conn.execute(
            "SELECT id, video_id, time_sec, label, created_at FROM bookmarks WHERE video_id=? ORDER BY time_sec ASC",
            (video_id,),
        ).fetchall()
        item["bookmarks"] = [dict(b) for b in bms]
        return item
    finally:
        conn.close()


def build_video_where(params: dict) -> tuple[str, list]:
    clauses = ["v.missing = 0"]
    args: list = []

    q = (params.get("q") or "").strip()
    if q:
        clauses.append("(v.title LIKE ? OR v.collection_name LIKE ? OR v.folder_raw LIKE ? OR v.note LIKE ?)")
        like = f"%{q}%"
        args.extend([like, like, like, like])

    collection = (params.get("collection") or "").strip()
    if collection:
        clauses.append("v.folder_raw = ?")
        args.append(collection)

    month = (params.get("month") or "").strip()
    if re.fullmatch(r"\d{4}-\d{2}", month):
        clauses.append("v.placed_month = ?")
        args.append(month)

    date_range = (params.get("date_range") or "").strip()
    range_days = {"1d": 1, "7d": 7, "30d": 30, "90d": 90, "365d": 365}.get(date_range)
    if range_days is not None:
        cutoff = time.time() - range_days * 86400
        clauses.append("v.ctime >= ?")
        args.append(cutoff)

    date_from = (params.get("date_from") or "").strip()
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_from):
        try:
            dt_from = datetime.strptime(date_from, "%Y-%m-%d")
            clauses.append("v.ctime >= ?")
            args.append(dt_from.timestamp())
        except ValueError:
            pass

    date_to = (params.get("date_to") or "").strip()
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_to):
        try:
            dt_to = datetime.strptime(date_to, "%Y-%m-%d")
            clauses.append("v.ctime <= ?")
            args.append(dt_to.timestamp() + 86399.999)
        except ValueError:
            pass

    flt = (params.get("filter") or "all").strip()
    if flt == "unwatched":
        clauses.append("v.watched_count = 0")
    elif flt == "dusty":
        clauses.append(
            "(v.watched_count = 0 OR (v.last_watched_at IS NOT NULL AND julianday('now','localtime') - julianday(v.last_watched_at) >= 14))"
        )
    elif flt == "favorites":
        clauses.append("v.is_favorite = 1")
    elif flt == "rated":
        clauses.append("v.rating >= 4")
    elif flt == "journal":
        clauses.append("(v.note != '' OR EXISTS (SELECT 1 FROM bookmarks b WHERE b.video_id = v.id))")
    elif flt == "recent":
        clauses.append("v.last_watched_at IS NOT NULL")

    tag_id = (params.get("tag") or "").strip()
    if tag_id.isdigit():
        clauses.append("EXISTS (SELECT 1 FROM video_tags vt WHERE vt.video_id = v.id AND vt.tag_id = ?)")
        args.append(int(tag_id))

    dur = (params.get("duration") or "").strip()
    if dur == "short":
        clauses.append("v.duration > 0 AND v.duration < 180")
    elif dur == "medium":
        clauses.append("v.duration >= 180 AND v.duration <= 900")
    elif dur == "long":
        clauses.append("v.duration > 900")

    return " AND ".join(clauses), args


# ---------------------------------------------------------------------------
# LAN Mobile Server (On-demand 0.0.0.0:8766 with 4-digit PIN & Offline QR)
# ---------------------------------------------------------------------------
def detect_lan_ips() -> list[str]:
    ips: list[str] = []
    # Collect all IPv4 addresses associated with hostname
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and not ip.startswith("169.254.") and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    # Also try default route socket trick
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        route_ip = s.getsockname()[0]
        s.close()
        if route_ip and not route_ip.startswith("127.") and route_ip not in ips:
            ips.append(route_ip)
    except Exception:
        pass

    # Prioritize standard home/Wi-Fi LAN ranges (192.168.* first, then 10.*, then 172.*)
    def _rank(ip: str) -> tuple[int, str]:
        if ip.startswith("192.168."):
            return (0, ip)
        if ip.startswith("10."):
            return (1, ip)
        if ip.startswith("172."):
            return (2, ip)
        return (3, ip)

    ips.sort(key=_rank)
    return ips


def probe_lan_reachable(ip: str, port: int) -> bool:
    """Quick self-test whether active_ip:port is reachable (detects VPN/TUN hijacking LAN routes)."""
    if not ip or ip.startswith("127."):
        return True
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(0.8)
    try:
        s.connect((ip, port))
        s.sendall(f"GET /api/ping HTTP/1.1\r\nHost: {ip}:{port}\r\nConnection: close\r\n\r\n".encode("ascii"))
        resp = s.recv(128)
        return b"200 OK" in resp
    except Exception:
        return False
    finally:
        s.close()


def get_lan_status() -> dict:
    with LAN_LOCK:
        ips = detect_lan_ips()
        active_ip = LAN_STATE["active_ip"]
        if not active_ip or active_ip not in ips:
            active_ip = ips[0] if ips else "127.0.0.1"
            LAN_STATE["active_ip"] = active_ip
        port = int(LAN_STATE["port"])
        pin = LAN_STATE["pin"]
        enabled = bool(LAN_STATE["enabled"])
        url = f"http://{active_ip}:{port}/?pin={pin}" if (enabled and pin) else f"http://{active_ip}:{port}/"
        plain_url = f"http://{active_ip}:{port}/"
        qr_svg = make_qr_svg(url) if enabled else ""
    self_ok = probe_lan_reachable(active_ip, port) if enabled else None
    return {
        "enabled": enabled,
        "port": port,
        "pin": pin,
        "ips": ips,
        "active_ip": active_ip,
        "url": url,
        "plain_url": plain_url,
        "qr_svg": qr_svg,
        "self_ok": self_ok,
    }


def toggle_lan_server(enabled: bool | None = None, preferred_ip: str = "", regenerate_pin: bool = False) -> dict:
    with LAN_LOCK:
        cfg = load_config()
        port = int(cfg.get("lan_port", 8766))
        LAN_STATE["port"] = port

        if preferred_ip:
            LAN_STATE["active_ip"] = preferred_ip.strip()
        if regenerate_pin or not LAN_STATE["pin"]:
            LAN_STATE["pin"] = f"{random.randint(1000, 9999)}"

        if enabled is True and not LAN_STATE["enabled"]:
            try:
                srv = ThreadingHTTPServer(("0.0.0.0", port), LanCinemaHandler)
            except OSError as e:
                return {"ok": False, "error": f"无法开启局域网端口 {port}：{e}"}
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            LAN_STATE["server"] = srv
            LAN_STATE["thread"] = t
            LAN_STATE["enabled"] = True
            print(f"[Velvet Cinema] 手机局域网躺看已开启: 0.0.0.0:{port} (PIN: {LAN_STATE['pin']})")
        elif enabled is False and LAN_STATE["enabled"]:
            srv = LAN_STATE.get("server")
            LAN_STATE["enabled"] = False
            LAN_STATE["server"] = None
            LAN_STATE["thread"] = None
            if srv is not None:
                threading.Thread(target=lambda s=srv: (s.shutdown(), s.server_close()), daemon=True).start()
            print("[Velvet Cinema] 手机局域网躺看已关闭。")

    status = get_lan_status()
    status["ok"] = True
    return status


# ---------------------------------------------------------------------------
# HTTP Request Handler
# ---------------------------------------------------------------------------
class CinemaHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        # Keep console clean; uncomment for debug
        pass

    def _send_json(self, payload: dict | list, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _serve_file(self, path: Path, content_type: str | None = None, cache_control: str = "no-cache") -> None:
        if not path.exists() or not path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return
        ctype = content_type or mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype = f"{ctype}; charset=utf-8"
        data = path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache_control)
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _stream_video(self, video_id: int) -> None:
        conn = get_db()
        try:
            row = conn.execute("SELECT abs_path, filename FROM videos WHERE id=?", (video_id,)).fetchone()
        finally:
            conn.close()
        if not row or not os.path.exists(row["abs_path"]):
            self.send_error(HTTPStatus.NOT_FOUND, "Video not found")
            return

        abs_path = row["abs_path"]
        file_size = os.path.getsize(abs_path)
        ctype = mimetypes.guess_type(abs_path)[0] or "video/mp4"

        range_header = self.headers.get("Range")
        start = 0
        end = file_size - 1
        status = HTTPStatus.OK

        if range_header and range_header.startswith("bytes="):
            spec = range_header[6:].split(",")[0].strip()
            parts = spec.split("-")
            try:
                if parts[0]:
                    start = int(parts[0])
                if len(parts) > 1 and parts[1]:
                    end = int(parts[1])
                elif not parts[0] and len(parts) > 1 and parts[1]:
                    # suffix range: bytes=-500
                    suffix = int(parts[1])
                    start = max(0, file_size - suffix)
                    end = file_size - 1
            except ValueError:
                start, end = 0, file_size - 1

            if start >= file_size:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return

            end = min(end, file_size - 1)
            status = HTTPStatus.PARTIAL_CONTENT

        content_len = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(content_len))
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.send_header("Cache-Control", "private, max-age=3600")
        self.end_headers()

        chunk_size = 256 * 1024
        try:
            with open(abs_path, "rb") as f:
                f.seek(start)
                remaining = content_len
                while remaining > 0:
                    buf = f.read(min(chunk_size, remaining))
                    if not buf:
                        break
                    self.wfile.write(buf)
                    remaining -= len(buf)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass

    # -----------------------------------------------------------------------
    # Routing: GET
    # -----------------------------------------------------------------------
    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}

        if path == "/" or path == "/index.html":
            return self._serve_file(STATIC_DIR / "index.html", "text/html")
        if path.startswith("/static/"):
            rel = path[len("/static/"):]
            target = (STATIC_DIR / rel).resolve()
            if str(target).startswith(str(STATIC_DIR.resolve())):
                return self._serve_file(target)
            self.send_error(HTTPStatus.FORBIDDEN)
            return

        if path == "/api/ping":
            return self._send_json({"ok": True})
        if path == "/api/stats":
            return self._handle_stats()
        if path == "/api/collections":
            return self._handle_collections(qs)
        if path == "/api/videos":
            return self._handle_list_videos(qs)
        if path == "/api/tags":
            return self._handle_list_tags()
        if path == "/api/config":
            return self._send_json(load_config())
        if path == "/api/lan/status":
            return self._send_json(get_lan_status())
        if path == "/api/prewarm":
            with PREWARM_LOCK:
                return self._send_json(dict(PREWARM_STATE))

        m_vid = re.fullmatch(r"/api/videos/(\d+)", path)
        if m_vid:
            detail = get_video_detail(int(m_vid.group(1)))
            if not detail:
                return self._send_json({"error": "影片不存在"}, 404)
            return self._send_json(detail)

        m_thumb = re.fullmatch(r"/api/thumb/(\d+)", path)
        if m_thumb:
            vid_id = int(m_thumb.group(1))
            tpath = ensure_thumbnail(vid_id)
            if tpath and tpath.exists():
                return self._serve_file(tpath, cache_control="public, max-age=86400")
            # Return tiny elegant SVG placeholder on error
            svg = (
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270">'
                '<rect width="480" height="270" fill="#181512"/>'
                '<circle cx="240" cy="135" r="34" fill="none" stroke="#d8b370" stroke-opacity="0.4" stroke-width="2"/>'
                '<polygon points="232,120 232,150 258,135" fill="#d8b370" fill-opacity="0.6"/>'
                "</svg>"
            ).encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
            self.send_header("Content-Length", str(len(svg)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(svg)
            return

        m_stream = re.fullmatch(r"/api/stream/(\d+)", path)
        if m_stream:
            return self._stream_video(int(m_stream.group(1)))

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    # -----------------------------------------------------------------------
    # Routing: POST / PATCH / DELETE
    # -----------------------------------------------------------------------
    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self._read_json_body()

        if path == "/api/scan":
            return self._send_json(scan_library(body.get("media_root")))
        if path == "/api/config":
            cfg = load_config()
            if "media_root" in body and isinstance(body["media_root"], str) and body["media_root"].strip():
                cfg["media_root"] = body["media_root"].strip()
                save_config(cfg)
            return self._send_json({"ok": True, "config": cfg})
        if path == "/api/blindbox":
            return self._handle_blindbox(body)
        if path == "/api/feed":
            return self._handle_feed(body)
        if path == "/api/lan/toggle":
            return self._send_json(
                toggle_lan_server(
                    enabled=body.get("enabled") if "enabled" in body else None,
                    preferred_ip=str(body.get("ip") or ""),
                    regenerate_pin=bool(body.get("regenerate_pin")),
                )
            )
        if path == "/api/tags":
            return self._handle_create_tag(body)
        if path == "/api/prewarm/start":
            return self._send_json(start_prewarm(body.get("collection") or ""))
        if path == "/api/prewarm/stop":
            return self._send_json(stop_prewarm())

        m_watch = re.fullmatch(r"/api/videos/(\d+)/watch", path)
        if m_watch:
            return self._handle_record_watch(int(m_watch.group(1)))

        m_bm = re.fullmatch(r"/api/videos/(\d+)/bookmarks", path)
        if m_bm:
            return self._handle_add_bookmark(int(m_bm.group(1)), body)

        m_thumb = re.fullmatch(r"/api/videos/(\d+)/thumb", path)
        if m_thumb:
            return self._handle_update_thumb(int(m_thumb.group(1)), body)

        m_ext = re.fullmatch(r"/api/videos/(\d+)/open-external", path)
        if m_ext:
            return self._handle_open_external(int(m_ext.group(1)), body)

        m_rev = re.fullmatch(r"/api/videos/(\d+)/reveal", path)
        if m_rev:
            return self._handle_reveal(int(m_rev.group(1)))

        self._send_json({"error": "Unknown endpoint"}, 404)

    def do_PATCH(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self._read_json_body()

        m_vid = re.fullmatch(r"/api/videos/(\d+)", path)
        if m_vid:
            return self._handle_patch_video(int(m_vid.group(1)), body)

        self._send_json({"error": "Unknown endpoint"}, 404)

    def do_DELETE(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        m_bm = re.fullmatch(r"/api/bookmarks/(\d+)", path)
        if m_bm:
            conn = get_db()
            try:
                conn.execute("DELETE FROM bookmarks WHERE id=?", (int(m_bm.group(1)),))
                conn.commit()
            finally:
                conn.close()
            return self._send_json({"ok": True})

        m_tag = re.fullmatch(r"/api/tags/(\d+)", path)
        if m_tag:
            conn = get_db()
            try:
                conn.execute("DELETE FROM tags WHERE id=?", (int(m_tag.group(1)),))
                conn.commit()
            finally:
                conn.close()
            return self._send_json({"ok": True})

        m_vid = re.fullmatch(r"/api/videos/(\d+)", path)
        if m_vid:
            qs = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
            permanent = qs.get("permanent") in ("1", "true", "yes")
            return self._handle_delete_video(int(m_vid.group(1)), permanent=permanent)

        self._send_json({"error": "Unknown endpoint"}, 404)

    # -----------------------------------------------------------------------
    # Endpoint Implementations
    # -----------------------------------------------------------------------
    def _handle_stats(self) -> None:
        conn = get_db()
        try:
            row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_videos,
                    COUNT(DISTINCT folder_raw) AS total_collections,
                    SUM(CASE WHEN watched_count > 0 THEN 1 ELSE 0 END) AS watched_videos,
                    SUM(CASE WHEN watched_count = 0 THEN 1 ELSE 0 END) AS unwatched_videos,
                    SUM(CASE WHEN is_favorite = 1 THEN 1 ELSE 0 END) AS favorite_videos,
                    SUM(CASE WHEN rating >= 4 THEN 1 ELSE 0 END) AS high_rated_videos,
                    SUM(CASE WHEN note != '' THEN 1 ELSE 0 END) AS noted_videos,
                    COALESCE(SUM(watched_count), 0) AS total_plays,
                    COALESCE(SUM(size_bytes), 0) AS total_size_bytes
                FROM videos
                WHERE missing = 0
                """
            ).fetchone()
            bm_total = conn.execute("SELECT COUNT(*) FROM bookmarks").fetchone()[0]
            journal_videos = conn.execute(
                """
                SELECT COUNT(*) FROM videos v
                WHERE v.missing = 0 AND (v.note != '' OR EXISTS (SELECT 1 FROM bookmarks b WHERE b.video_id = v.id))
                """
            ).fetchone()[0]
            recent_rows = conn.execute(
                """
                SELECT * FROM videos
                WHERE missing = 0 AND last_watched_at IS NOT NULL
                ORDER BY last_watched_at DESC
                LIMIT 8
                """
            ).fetchall()
            recent = enrich_videos(conn, recent_rows)
            month_rows = conn.execute(
                """
                SELECT placed_month AS month, COUNT(*) AS count
                FROM videos
                WHERE missing = 0 AND placed_month != ''
                GROUP BY placed_month
                ORDER BY placed_month DESC
                """
            ).fetchall()
            months = [dict(mr) for mr in month_rows]
        finally:
            conn.close()

        cached_thumbs = sum(1 for _ in THUMB_DIR.glob("*.jpg"))
        with PREWARM_LOCK:
            prewarm = dict(PREWARM_STATE)

        stats = dict(row) if row else {}
        stats["total_bookmarks"] = bm_total
        stats["journal_videos"] = journal_videos
        stats["cached_thumbs"] = cached_thumbs
        stats["recent"] = recent
        stats["months"] = months
        stats["prewarm"] = prewarm
        stats["scan"] = dict(LAST_SCAN_INFO)
        stats["media_root"] = load_config().get("media_root", "")
        self._send_json(stats)

    def _handle_collections(self, qs: dict) -> None:
        sort = qs.get("sort", "code")
        order_sql = {
            "code": "folder_raw ASC",
            "count": "video_count DESC, folder_raw ASC",
            "name": "collection_name ASC",
            "watched": "watched_count DESC, video_count DESC",
            "unwatched": "(video_count - watched_count) DESC, folder_raw ASC",
        }.get(sort, "folder_raw ASC")

        conn = get_db()
        try:
            rows = conn.execute(
                f"""
                SELECT
                    folder_raw,
                    folder_code,
                    collection_name,
                    COUNT(*) AS video_count,
                    SUM(CASE WHEN watched_count > 0 THEN 1 ELSE 0 END) AS watched_count,
                    SUM(CASE WHEN is_favorite = 1 THEN 1 ELSE 0 END) AS favorite_count,
                    MAX(last_watched_at) AS last_watched_at,
                    MIN(id) AS sample_video_id,
                    SUM(size_bytes) AS total_size
                FROM videos
                WHERE missing = 0
                GROUP BY folder_raw
                ORDER BY {order_sql}
                """
            ).fetchall()

            # Grab up to 4 sample video IDs per collection for the 4-panel mosaic showcase
            sample_rows = conn.execute(
                """
                SELECT folder_raw, id FROM (
                    SELECT folder_raw, id,
                           ROW_NUMBER() OVER (PARTITION BY folder_raw ORDER BY is_favorite DESC, rating DESC, id ASC) AS rn
                    FROM videos
                    WHERE missing = 0
                ) WHERE rn <= 4
                ORDER BY folder_raw, rn
                """
            ).fetchall()
            samples_map: dict[str, list[int]] = {}
            for sr in sample_rows:
                samples_map.setdefault(sr["folder_raw"], []).append(sr["id"])

            data = []
            for r in rows:
                d = dict(r)
                d["sample_video_ids"] = samples_map.get(r["folder_raw"], [r["sample_video_id"]])
                data.append(d)
        finally:
            conn.close()
        self._send_json({"collections": data})

    def _handle_list_videos(self, qs: dict) -> None:
        where_sql, args = build_video_where(qs)
        page = max(1, int(qs.get("page") or 1))
        page_size = min(120, max(12, int(qs.get("page_size") or 36)))
        offset = (page - 1) * page_size

        sort = qs.get("sort", "folder")
        seed = qs.get("seed")
        if sort == "random":
            # Deterministic per-session pseudo-random order using seed so pagination works nicely
            try:
                s_int = int(seed) if seed else 42
            except ValueError:
                s_int = 42
            order_sql = f"((v.id * 1103515245 + {s_int}) & 2147483647) ASC"
        else:
            order_sql = {
                "folder": "v.folder_raw ASC, v.title ASC",
                "newest_placed": "v.ctime DESC, v.id DESC",
                "oldest_placed": "v.ctime ASC, v.id ASC",
                "title": "v.title ASC",
                "newest_file": "v.mtime DESC, v.id DESC",
                "last_watched": "CASE WHEN v.last_watched_at IS NULL THEN 1 ELSE 0 END, v.last_watched_at DESC",
                "most_watched": "v.watched_count DESC, v.last_watched_at DESC",
                "rating": "v.rating DESC, v.is_favorite DESC, v.watched_count DESC",
                "dusty": "v.watched_count ASC, CASE WHEN v.last_watched_at IS NULL THEN '' ELSE v.last_watched_at END ASC, v.ctime ASC",
                "size_desc": "v.size_bytes DESC",
            }.get(sort, "v.folder_raw ASC, v.title ASC")

        conn = get_db()
        try:
            total = conn.execute(f"SELECT COUNT(*) FROM videos v WHERE {where_sql}", args).fetchone()[0]
            rows = conn.execute(
                f"SELECT v.* FROM videos v WHERE {where_sql} ORDER BY {order_sql} LIMIT ? OFFSET ?",
                [*args, page_size, offset],
            ).fetchall()
            items = enrich_videos(conn, rows)
        finally:
            conn.close()

        self._send_json(
            {
                "items": items,
                "total": total,
                "page": page,
                "page_size": page_size,
                "total_pages": max(1, (total + page_size - 1) // page_size),
            }
        )

    def _handle_list_tags(self) -> None:
        conn = get_db()
        try:
            rows = conn.execute(
                """
                SELECT t.id, t.name, t.color, COUNT(vt.video_id) AS count
                FROM tags t
                LEFT JOIN video_tags vt ON vt.tag_id = t.id
                LEFT JOIN videos v ON v.id = vt.video_id AND v.missing = 0
                GROUP BY t.id
                ORDER BY t.id ASC
                """
            ).fetchall()
            self._send_json({"tags": [dict(r) for r in rows]})
        finally:
            conn.close()

    def _handle_create_tag(self, body: dict) -> None:
        name = (body.get("name") or "").strip()
        color = (body.get("color") or "#d8b370").strip()
        if not name or len(name) > 24:
            return self._send_json({"error": "标签名需为 1-24 个字符"}, 400)
        conn = get_db()
        try:
            conn.execute("INSERT OR IGNORE INTO tags (name, color) VALUES (?, ?)", (name, color))
            conn.commit()
            row = conn.execute("SELECT id, name, color FROM tags WHERE name=?", (name,)).fetchone()
            self._send_json({"ok": True, "tag": dict(row)})
        finally:
            conn.close()

    def _handle_patch_video(self, video_id: int, body: dict) -> None:
        conn = get_db()
        try:
            exists = conn.execute("SELECT id FROM videos WHERE id=?", (video_id,)).fetchone()
            if not exists:
                return self._send_json({"error": "影片不存在"}, 404)

            sets = []
            args = []
            if "rating" in body:
                rating = max(0, min(5, int(body["rating"] or 0)))
                sets.append("rating=?")
                args.append(rating)
            if "is_favorite" in body:
                fav = 1 if body["is_favorite"] else 0
                sets.append("is_favorite=?")
                args.append(fav)
            if "note" in body:
                note = str(body["note"] or "")
                sets.append("note=?")
                args.append(note)

            if sets:
                args.append(video_id)
                conn.execute(f"UPDATE videos SET {', '.join(sets)} WHERE id=?", args)

            if "tag_ids" in body and isinstance(body["tag_ids"], list):
                conn.execute("DELETE FROM video_tags WHERE video_id=?", (video_id,))
                clean_ids = [int(tid) for tid in body["tag_ids"] if str(tid).isdigit()]
                conn.executemany(
                    "INSERT OR IGNORE INTO video_tags (video_id, tag_id) VALUES (?, ?)",
                    [(video_id, tid) for tid in clean_ids],
                )

            conn.commit()
        finally:
            conn.close()

        detail = get_video_detail(video_id)
        self._send_json({"ok": True, "video": detail})

    def _handle_record_watch(self, video_id: int) -> None:
        now_iso = datetime.now().isoformat(timespec="seconds")
        conn = get_db()
        try:
            conn.execute(
                "UPDATE videos SET watched_count = watched_count + 1, last_watched_at = ? WHERE id = ?",
                (now_iso, video_id),
            )
            conn.execute(
                "INSERT INTO watch_history (video_id, watched_at) VALUES (?, ?)",
                (video_id, now_iso),
            )
            conn.commit()
        finally:
            conn.close()
        detail = get_video_detail(video_id)
        self._send_json({"ok": True, "video": detail})

    def _handle_add_bookmark(self, video_id: int, body: dict) -> None:
        try:
            time_sec = max(0.0, float(body.get("time_sec", 0.0)))
        except (TypeError, ValueError):
            time_sec = 0.0
        label = (body.get("label") or "").strip() or "高能时刻"
        now_iso = datetime.now().isoformat(timespec="seconds")
        conn = get_db()
        try:
            cur = conn.execute(
                "INSERT INTO bookmarks (video_id, time_sec, label, created_at) VALUES (?, ?, ?, ?)",
                (video_id, time_sec, label, now_iso),
            )
            bm_id = cur.lastrowid
            conn.commit()
            row = conn.execute("SELECT * FROM bookmarks WHERE id=?", (bm_id,)).fetchone()
            self._send_json({"ok": True, "bookmark": dict(row)})
        finally:
            conn.close()

    def _handle_update_thumb(self, video_id: int, body: dict) -> None:
        mode = body.get("mode", "timestamp")
        conn = get_db()
        try:
            row = conn.execute("SELECT abs_path, duration FROM videos WHERE id=?", (video_id,)).fetchone()
        finally:
            conn.close()
        if not row:
            return self._send_json({"error": "影片不存在"}, 404)

        duration = float(row["duration"] or 0.0)
        if duration <= 0.0:
            duration, _, _ = probe_video_meta(row["abs_path"])

        if mode == "random":
            if duration > 3.0:
                ts = random.uniform(duration * 0.08, duration * 0.88)
            else:
                ts = random.uniform(0.0, max(0.2, duration * 0.8))
        else:
            try:
                ts = max(0.0, float(body.get("time_sec", 0.0)))
            except (TypeError, ValueError):
                ts = 0.0

        tpath = ensure_thumbnail(video_id, force_ts=ts)
        if not tpath:
            return self._send_json({"ok": False, "error": "截取封面失败"}, 500)
        detail = get_video_detail(video_id)
        self._send_json({"ok": True, "video": detail, "thumb_version": detail["thumb_version"] if detail else 1})

    def _handle_open_external(self, video_id: int, body: dict) -> None:
        conn = get_db()
        try:
            row = conn.execute("SELECT abs_path FROM videos WHERE id=?", (video_id,)).fetchone()
        finally:
            conn.close()
        if not row or not os.path.exists(row["abs_path"]):
            return self._send_json({"ok": False, "error": "本地文件不存在"}, 404)

        try:
            if os.name == "nt":
                os.startfile(row["abs_path"])  # type: ignore[attr-defined]
            else:
                subprocess.Popen(["xdg-open", row["abs_path"]])
        except Exception as e:
            return self._send_json({"ok": False, "error": str(e)}, 500)

        if body.get("record_watch", True):
            return self._handle_record_watch(video_id)
        self._send_json({"ok": True})

    def _handle_delete_video(self, video_id: int, permanent: bool = False) -> None:
        conn = get_db()
        try:
            row = conn.execute("SELECT id, abs_path, filename, folder_raw FROM videos WHERE id=?", (video_id,)).fetchone()
        finally:
            conn.close()
        if not row:
            return self._send_json({"ok": False, "error": "影片记录不存在"}, 404)

        norm_path = os.path.normpath(row["abs_path"])
        media_root = os.path.normpath(load_config().get("media_root", DEFAULT_CONFIG["media_root"]))

        # Safety guard: only ever allow deleting files strictly inside media_root
        try:
            real_target = Path(norm_path).resolve()
            real_root = Path(media_root).resolve()
            if real_root not in real_target.parents:
                return self._send_json({"ok": False, "error": "安全拦截：目标文件不在当前片库目录内"}, 403)
        except Exception as e:
            return self._send_json({"ok": False, "error": f"路径校验失败：{e}"}, 400)

        # Delete file from disk (with short retries in case browser HTTP Range socket is still closing)
        deleted_mode = "missing"
        if os.path.exists(norm_path):
            last_err = None
            for attempt in range(6):
                try:
                    if permanent or os.name != "nt":
                        os.remove(norm_path)
                        deleted_mode = "permanent"
                    else:
                        if _win_move_to_recycle_bin(norm_path):
                            deleted_mode = "recycle_bin"
                        else:
                            raise OSError("移入回收站失败（文件可能正被其他程序占用）")
                    last_err = None
                    break
                except Exception as e:
                    last_err = e
                    time.sleep(0.18)
            if last_err is not None and os.path.exists(norm_path):
                return self._send_json({"ok": False, "error": f"删除文件失败：{last_err}"}, 500)

        # Clean cached thumbnail & database record
        tpath = thumb_cache_path(video_id)
        if tpath.exists():
            try:
                tpath.unlink()
            except OSError:
                pass

        conn = get_db()
        try:
            conn.execute("DELETE FROM videos WHERE id=?", (video_id,))
            conn.commit()
        finally:
            conn.close()

        self._send_json(
            {
                "ok": True,
                "deleted_id": video_id,
                "filename": row["filename"],
                "mode": deleted_mode,
            }
        )

    def _handle_reveal(self, video_id: int) -> None:
        conn = get_db()
        try:
            row = conn.execute("SELECT abs_path, filename FROM videos WHERE id=?", (video_id,)).fetchone()
        finally:
            conn.close()
        if not row or not os.path.exists(row["abs_path"]):
            return self._send_json({"ok": False, "error": "本地文件不存在"}, 404)

        norm_path = os.path.normpath(row["abs_path"])
        folder_path = str(Path(norm_path).parent)
        folder_name = Path(folder_path).name

        try:
            if os.name == "nt":
                opened = _win_reveal_and_focus(norm_path, folder_name)
                if not opened:
                    subprocess.Popen(f'explorer.exe /select,"{norm_path}"', shell=True)
            else:
                subprocess.Popen(["xdg-open", folder_path])
            self._send_json(
                {
                    "ok": True,
                    "abs_path": norm_path,
                    "folder_path": folder_path,
                    "filename": row["filename"],
                }
            )
        except Exception as e:
            self._send_json({"ok": False, "error": str(e)}, 500)

    def _append_scope_clauses(self, body: dict, clauses: list[str], args: list) -> None:
        collection = (body.get("collection") or "").strip()
        if collection:
            clauses.append("v.folder_raw = ?")
            args.append(collection)

        tag_id = str(body.get("tag") or "").strip()
        if tag_id.isdigit():
            clauses.append("EXISTS (SELECT 1 FROM video_tags vt WHERE vt.video_id = v.id AND vt.tag_id = ?)")
            args.append(int(tag_id))

        month = (body.get("month") or "").strip()
        if re.fullmatch(r"\d{4}-\d{2}", month):
            clauses.append("v.placed_month = ?")
            args.append(month)

        date_range = (body.get("date_range") or "").strip()
        range_days = {"1d": 1, "7d": 7, "30d": 30, "90d": 90, "365d": 365}.get(date_range)
        if range_days is not None:
            clauses.append("v.ctime >= ?")
            args.append(time.time() - range_days * 86400)

        date_from = (body.get("date_from") or "").strip()
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_from):
            try:
                clauses.append("v.ctime >= ?")
                args.append(datetime.strptime(date_from, "%Y-%m-%d").timestamp())
            except ValueError:
                pass

        date_to = (body.get("date_to") or "").strip()
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_to):
            try:
                clauses.append("v.ctime <= ?")
                args.append(datetime.strptime(date_to, "%Y-%m-%d").timestamp() + 86399.999)
            except ValueError:
                pass

        q = (body.get("q") or "").strip()
        if q:
            like = f"%{q}%"
            clauses.append("(v.title LIKE ? OR v.collection_name LIKE ? OR v.folder_raw LIKE ? OR v.note LIKE ?)")
            args.extend([like, like, like, like])

        flt = (body.get("filter") or "").strip()
        if flt == "unwatched":
            clauses.append("v.watched_count = 0")
        elif flt == "dusty":
            clauses.append(
                "(v.watched_count = 0 OR (v.last_watched_at IS NOT NULL AND julianday('now','localtime') - julianday(v.last_watched_at) >= 14))"
            )
        elif flt == "favorites":
            clauses.append("v.is_favorite = 1")
        elif flt == "rated":
            clauses.append("v.rating >= 4")
        elif flt == "journal":
            clauses.append("(v.note != '' OR EXISTS (SELECT 1 FROM bookmarks b WHERE b.video_id = v.id))")
        elif flt == "recent":
            clauses.append("v.last_watched_at IS NOT NULL")

    def _handle_blindbox(self, body: dict) -> None:
        mode = (body.get("mode") or "dusty").strip()
        exclude_ids = [int(x) for x in (body.get("exclude_ids") or []) if str(x).isdigit()]

        clauses = ["v.missing = 0"]
        args: list = []
        self._append_scope_clauses(body, clauses, args)

        if exclude_ids:
            excl_ph = ",".join("?" for _ in exclude_ids[-50:])
            clauses.append(f"v.id NOT IN ({excl_ph})")
            args.extend(exclude_ids[-50:])

        extra_clause = ""
        if mode == "dusty":
            # Prefer completely unwatched first; if all watched, pick among least recently watched
            extra_clause = " AND v.watched_count = 0"
        elif mode == "revisit":
            extra_clause = " AND (v.is_favorite = 1 OR v.rating >= 4)"
        elif mode == "long_ago":
            extra_clause = " AND v.watched_count > 0"

        where_base = " AND ".join(clauses)
        conn = get_db()
        try:
            if mode == "long_ago":
                # Pick randomly from the 40 oldest-watched films
                rows = conn.execute(
                    f"""
                    SELECT * FROM (
                        SELECT v.* FROM videos v
                        WHERE {where_base}{extra_clause}
                        ORDER BY v.last_watched_at ASC
                        LIMIT 40
                    ) ORDER BY RANDOM() LIMIT 1
                    """,
                    args,
                ).fetchall()
            else:
                rows = conn.execute(
                    f"SELECT v.* FROM videos v WHERE {where_base}{extra_clause} ORDER BY RANDOM() LIMIT 1",
                    args,
                ).fetchall()

            # Graceful fallback if strict mode pool is empty
            fallback_used = False
            if not rows and extra_clause:
                fallback_used = True
                rows = conn.execute(
                    f"SELECT v.* FROM videos v WHERE {where_base} ORDER BY RANDOM() LIMIT 1",
                    args,
                ).fetchall()

            if not rows:
                return self._send_json({"ok": False, "error": "当前筛选条件下没有可抽取的影片"})

            item = enrich_videos(conn, rows)[0]
            bms = conn.execute(
                "SELECT id, video_id, time_sec, label, created_at FROM bookmarks WHERE video_id=? ORDER BY time_sec ASC",
                (item["id"],),
            ).fetchall()
            item["bookmarks"] = [dict(b) for b in bms]
        finally:
            conn.close()

        # Pre-generate thumbnail + duration right away so the vintage ticket reveals crisply!
        ensure_thumbnail(item["id"])
        fresh = get_video_detail(item["id"]) or item

        # Craft poetic screening pitch for the ticket stub
        if fresh["watched_count"] == 0:
            ribbon = "✨ 首次启封 · 未拆封珍藏"
        elif fresh.get("dusty_days") is not None and fresh["dusty_days"] >= 30:
            ribbon = f"🕰️ 尘封 {fresh['dusty_days']} 天 · 久别重逢"
        elif fresh["is_favorite"]:
            ribbon = f"❤️ 私藏心头好 · 第 {fresh['watched_count'] + 1} 次重映"
        else:
            ribbon = f"🎞️ 特别加映 · 已观赏 {fresh['watched_count']} 次"

        ticket_no = hashlib.md5(f"{fresh['id']}-{time.time()}".encode()).hexdigest()[:6].upper()
        self._send_json(
            {
                "ok": True,
                "ticket": {
                    "ticket_no": f"VC-{ticket_no}",
                    "ribbon": ribbon,
                    "mode": mode,
                    "fallback_used": fallback_used,
                    "screened_at": datetime.now().strftime("%Y.%m.%d · %H:%M"),
                    "video": fresh,
                },
            }
        )

    def _handle_feed(self, body: dict) -> None:
        """Batch picker for Reels infinite feed, Multi-Screen Video Wall, and 8/16 Tournament PK."""
        mode = (body.get("mode") or "random").strip()
        limit = min(40, max(1, int(body.get("limit") or 18)))
        exclude_ids = [int(x) for x in (body.get("exclude_ids") or []) if str(x).isdigit()]

        # Strict scope clauses (collection / date_range / month / date_from..to / tag / q / filter)
        scope_clauses = ["v.missing = 0"]
        scope_args: list = []
        self._append_scope_clauses(body, scope_clauses, scope_args)

        clauses = list(scope_clauses)
        args = list(scope_args)
        if exclude_ids:
            excl = exclude_ids[-200:]
            clauses.append(f"v.id NOT IN ({','.join('?' for _ in excl)})")
            args.extend(excl)

        extra = ""
        if mode == "dusty":
            extra = " AND v.watched_count = 0"
        elif mode == "favorites":
            extra = " AND (v.is_favorite = 1 OR v.rating >= 4)"

        where_with_excl = " AND ".join(clauses)
        where_scope_only = " AND ".join(scope_clauses)
        conn = get_db()
        try:
            total_in_scope = conn.execute(
                f"SELECT COUNT(*) FROM videos v WHERE {where_scope_only}{extra}",
                scope_args,
            ).fetchone()[0]

            rows = conn.execute(
                f"SELECT v.* FROM videos v WHERE {where_with_excl}{extra} ORDER BY RANDOM() LIMIT ?",
                [*args, limit],
            ).fetchall()

            looped_scope = False
            # If user has already seen every video in this strict scope, reshuffle WITHIN the same scope (never leak out!)
            if not rows and exclude_ids and total_in_scope > 0:
                looped_scope = True
                rows = conn.execute(
                    f"SELECT v.* FROM videos v WHERE {where_scope_only}{extra} ORDER BY RANDOM() LIMIT ?",
                    [*scope_args, limit],
                ).fetchall()

            # Only relax mode (dusty/favorites) within the SAME scope if that mode itself has 0 matches
            if not rows and extra:
                rows = conn.execute(
                    f"SELECT v.* FROM videos v WHERE {where_scope_only} ORDER BY RANDOM() LIMIT ?",
                    [*scope_args, limit],
                ).fetchall()
                total_in_scope = conn.execute(
                    f"SELECT COUNT(*) FROM videos v WHERE {where_scope_only}",
                    scope_args,
                ).fetchone()[0]

            items = enrich_videos(conn, rows)
        finally:
            conn.close()
        self._send_json({"ok": True, "items": items, "total_in_scope": total_in_scope, "looped_scope": looped_scope})


class LanCinemaHandler(CinemaHandler):
    """PIN-gated handler exclusively for the on-demand LAN mobile server (0.0.0.0:8766)."""

    def _check_pin(self) -> bool:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/ping":
            return True
        expected = LAN_STATE.get("pin") or ""
        if not expected:
            return True
        qs = urllib.parse.parse_qs(parsed.query)
        # Allow ?pin=XXXX auto-login from QR code scan
        q_pin = (qs.get("pin") or [""])[0].strip()
        if q_pin == expected:
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Set-Cookie", f"vc_pin={expected}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200")
            self.send_header("Location", "/")
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return False

        cookie_hdr = self.headers.get("Cookie") or ""
        jar = SimpleCookie()
        try:
            jar.load(cookie_hdr)
        except Exception:
            pass
        if "vc_pin" in jar and jar["vc_pin"].value == expected:
            return True

        # Reject unauthorized requests with a sleek dark-gold PIN entry screen (or 401 for API)
        if parsed.path.startswith("/api/"):
            self._send_json({"error": "需要输入 4 位访问口令"}, 401)
            return False

        html = """<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Velvet Cinema · 私人验证</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0a09;color:#f3ece2;font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif}
.card{width:320px;padding:30px 24px;border-radius:18px;background:#171411;border:1px solid rgba(216,179,112,.35);text-align:center;box-shadow:0 24px 60px rgba(0,0,0,.6)}
h2{margin:0 0 8px;color:#f0cf8e;font-size:20px;font-weight:600}
p{margin:0 0 20px;color:#9a8f82;font-size:13px}
input{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid rgba(216,179,112,.3);background:#0f0d0b;color:#f3ece2;font-size:22px;text-align:center;letter-spacing:.45em;outline:none}
button{margin-top:14px;width:100%;padding:12px;border:none;border-radius:99px;background:linear-gradient(135deg,#e5c380,#bf8f47);color:#16110b;font-weight:700;font-size:15px;cursor:pointer}
</style></head><body><div class="card">
<h2>VELVET CINEMA</h2><p>请输入电脑端显示的 4 位访问口令</p>
<form method="GET" action="/"><input name="pin" type="tel" maxlength="4" placeholder="••••" autofocus required/>
<button type="submit">进入私人放映厅</button></form></div></body></html>""".encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(html)))
        self.end_headers()
        self.wfile.write(html)
        return False

    def do_GET(self) -> None:
        if not self._check_pin():
            return
        super().do_GET()

    def do_POST(self) -> None:
        if not self._check_pin():
            return
        # Disallow remote clients from toggling LAN settings or opening PC Explorer
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path in ("/api/lan/toggle", "/api/config") or parsed.path.endswith(("/reveal", "/open-external")):
            return self._send_json({"error": "此操作仅限本机电脑执行"}, 403)
        super().do_POST()

    def do_PATCH(self) -> None:
        if not self._check_pin():
            return
        super().do_PATCH()

    def do_DELETE(self) -> None:
        if not self._check_pin():
            return
        super().do_DELETE()


# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------
def _win_move_to_recycle_bin(norm_path: str) -> bool:
    """Move a local file cleanly into Windows Recycle Bin via SHFileOperationW."""
    if os.name != "nt":
        return False

    class SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [
            ("hwnd", ctypes.c_void_p),
            ("wFunc", ctypes.c_uint),
            ("pFrom", ctypes.c_void_p),
            ("pTo", ctypes.c_void_p),
            ("fFlags", ctypes.c_ushort),
            ("fAnyOperationsAborted", ctypes.c_int),
            ("hNameMappings", ctypes.c_void_p),
            ("lpszProgressTitle", ctypes.c_void_p),
        ]

    shell32 = ctypes.windll.shell32
    shell32.SHFileOperationW.argtypes = [ctypes.POINTER(SHFILEOPSTRUCTW)]
    shell32.SHFileOperationW.restype = ctypes.c_int

    buf = ctypes.create_unicode_buffer(norm_path + "\0")
    op = SHFILEOPSTRUCTW()
    op.hwnd = None
    op.wFunc = 3  # FO_DELETE
    op.pFrom = ctypes.addressof(buf)
    op.pTo = None
    op.fFlags = 0x0004 | 0x0010 | 0x0040 | 0x0400  # FOF_SILENT | FOF_NOCONFIRMATION | FOF_ALLOWUNDO | FOF_NOERRORUI
    op.fAnyOperationsAborted = 0
    op.hNameMappings = None
    op.lpszProgressTitle = None

    res = shell32.SHFileOperationW(ctypes.byref(op))
    return res == 0 and not os.path.exists(norm_path)


def _win_reveal_and_focus(norm_path: str, folder_name: str) -> bool:
    """Open Windows Explorer highlighting the exact file and force-bring the window to foreground."""
    if os.name != "nt":
        return False
    ok = False
    try:
        ole32 = ctypes.windll.ole32
        shell32 = ctypes.windll.shell32
        user32 = ctypes.windll.user32

        ole32.CoInitialize.argtypes = [ctypes.c_void_p]
        ole32.CoInitialize.restype = ctypes.c_long
        ole32.CoUninitialize.argtypes = []
        ole32.CoUninitialize.restype = None
        ole32.CoTaskMemFree.argtypes = [ctypes.c_void_p]
        ole32.CoTaskMemFree.restype = None

        shell32.SHParseDisplayName.argtypes = [
            ctypes.c_wchar_p,
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_void_p),
            ctypes.c_ulong,
            ctypes.POINTER(ctypes.c_ulong),
        ]
        shell32.SHParseDisplayName.restype = ctypes.c_long

        shell32.SHOpenFolderAndSelectItems.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_void_p,
            ctypes.c_ulong,
        ]
        shell32.SHOpenFolderAndSelectItems.restype = ctypes.c_long

        user32.AllowSetForegroundWindow.argtypes = [ctypes.c_uint]
        user32.AllowSetForegroundWindow.restype = ctypes.c_bool

        ole32.CoInitialize(None)
        try:
            user32.AllowSetForegroundWindow(0xFFFFFFFF)
            pidl = ctypes.c_void_p()
            hr = shell32.SHParseDisplayName(norm_path, None, ctypes.byref(pidl), 0, None)
            if hr == 0 and pidl.value:
                try:
                    hr2 = shell32.SHOpenFolderAndSelectItems(pidl, 0, None, 0)
                    ok = hr2 == 0
                finally:
                    ole32.CoTaskMemFree(pidl)
        finally:
            ole32.CoUninitialize()

        # Bring the Explorer window to foreground reliably (even over a focused browser)
        if ok:
            def _bring_to_front():
                time.sleep(0.28)
                try:
                    EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
                    user32.EnumWindows.argtypes = [EnumWindowsProc, ctypes.c_void_p]
                    user32.GetClassNameW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
                    user32.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
                    user32.IsWindowVisible.argtypes = [ctypes.c_void_p]
                    user32.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
                    user32.SetForegroundWindow.argtypes = [ctypes.c_void_p]
                    user32.BringWindowToTop.argtypes = [ctypes.c_void_p]
                    user32.SetWindowPos.argtypes = [
                        ctypes.c_void_p, ctypes.c_void_p,
                        ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint,
                    ]

                    target_hwnds = []
                    cls_buf = ctypes.create_unicode_buffer(128)
                    title_buf = ctypes.create_unicode_buffer(256)

                    def _cb(hwnd, _):
                        if user32.IsWindowVisible(hwnd):
                            user32.GetClassNameW(hwnd, cls_buf, 128)
                            if cls_buf.value == "CabinetWClass":
                                user32.GetWindowTextW(hwnd, title_buf, 256)
                                if folder_name and folder_name.lower() in title_buf.value.lower():
                                    target_hwnds.append(hwnd)
                        return True

                    user32.EnumWindows(EnumWindowsProc(_cb), 0)
                    if target_hwnds:
                        hwnd = target_hwnds[0]
                        user32.ShowWindow(hwnd, 9)  # SW_RESTORE
                        # Briefly set TOPMOST then NOTOPMOST to punch through browser focus lock
                        HWND_TOPMOST = ctypes.c_void_p(-1)
                        HWND_NOTOPMOST = ctypes.c_void_p(-2)
                        SWP_NOMOVE_NOSIZE = 0x0001 | 0x0002 | 0x0040
                        user32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE_NOSIZE)
                        user32.SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE_NOSIZE)
                        user32.BringWindowToTop(hwnd)
                        user32.SetForegroundWindow(hwnd)
                except Exception:
                    pass

            threading.Thread(target=_bring_to_front, daemon=True).start()
    except Exception:
        ok = False
    return ok


def _compute_dir_fingerprint(root_str: str) -> tuple[int, int, float] | None:
    """Fast recursive check of folder count, video file count, and dir mtimes at any depth."""
    if not root_str or not os.path.isdir(root_str):
        return None
    dir_count = 0
    video_count = 0
    mtime_sum = 0.0
    try:
        for dirpath, dirnames, filenames in os.walk(root_str):
            dirnames[:] = [
                d for d in dirnames
                if not d.startswith(".") and d not in {"$RECYCLE.BIN", "System Volume Information"}
            ]
            dir_count += 1
            try:
                mtime_sum += os.stat(dirpath).st_mtime
            except OSError:
                pass
            for fn in filenames:
                if os.path.splitext(fn)[1].lower() in VIDEO_EXTS:
                    video_count += 1
        return (dir_count, video_count, round(mtime_sum, 1))
    except OSError:
        return None


def start_auto_watcher(interval_sec: int = 60) -> None:
    """Silently watches media_root for folder/file additions and auto-syncs the library."""
    def _loop():
        last_fp = _compute_dir_fingerprint(load_config().get("media_root", ""))
        while True:
            time.sleep(interval_sec)
            try:
                root = load_config().get("media_root", "")
                fp = _compute_dir_fingerprint(root)
                if fp is not None and fp != last_fp:
                    last_fp = fp
                    res = scan_library(root)
                    if res.get("ok") and (res.get("added") or res.get("missing") or res.get("updated")):
                        print(
                            f"[Velvet Cinema] 检测到片库变动，已自动更新: 共 {res['total']} 部 "
                            f"(新增 {res['added']} / 更新 {res['updated']} / 移除 {res['missing']})"
                        )
            except Exception:
                pass

    threading.Thread(target=_loop, daemon=True).start()


def main() -> None:
    init_db()
    cfg = load_config()
    host = cfg.get("host", "127.0.0.1")
    port = int(cfg.get("port", 8765))

    # Perform initial scan on startup (fast ~2s for 4800+ files)
    print(f"[Velvet Cinema] 正在扫描片库: {cfg.get('media_root')} ...")
    res = scan_library()
    if res.get("ok"):
        print(
            f"[Velvet Cinema] 扫描完成: 共 {res['total']} 部影片 "
            f"(新增 {res['added']} / 更新 {res['updated']} / 耗时 {res['elapsed_ms']}ms)"
        )
    else:
        print(f"[Velvet Cinema] 提示: {res.get('error')}")

    start_auto_watcher(60)

    server = ThreadingHTTPServer((host, port), CinemaHandler)
    print(f"[Velvet Cinema] 午夜私人放映厅已就绪: http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[Velvet Cinema] 放映厅已打烊，晚安。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
