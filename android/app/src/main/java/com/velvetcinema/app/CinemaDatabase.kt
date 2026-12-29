package com.velvetcinema.app

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

data class ScannedVideo(
    val mediaStoreId: Long,
    val contentUri: String,
    val relPath: String,
    val absPath: String,
    val filename: String,
    val title: String,
    val folderRaw: String,
    val folderCode: String,
    val collectionName: String,
    val subfolder: String,
    val sizeBytes: Long,
    val mtime: Double,
    val ctime: Double,
    val placedMonth: String,
    val duration: Double,
    val width: Int,
    val height: Int,
)

class CinemaDatabase(context: Context) : SQLiteOpenHelper(context, "velvet_cinema.db", null, 1) {

    private val thumbDir: File = File(context.cacheDir, "thumbs").apply { mkdirs() }

    init {
        setWriteAheadLoggingEnabled(true)
    }

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.setForeignKeyConstraintsEnabled(true)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS videos (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                media_store_id INTEGER NOT NULL DEFAULT 0,
                content_uri TEXT NOT NULL DEFAULT '',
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
                ctime REAL NOT NULL DEFAULT 0,
                placed_month TEXT NOT NULL DEFAULT '',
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
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_videos_folder ON videos(folder_raw)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_videos_collection ON videos(collection_name)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_videos_watched ON videos(watched_count, last_watched_at)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_videos_fav ON videos(is_favorite, rating)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_videos_missing ON videos(missing)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_videos_ctime ON videos(ctime DESC)")
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_videos_month ON videos(placed_month)")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS tags (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT UNIQUE NOT NULL,
                color TEXT NOT NULL DEFAULT '#d8b370'
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS video_tags (
                video_id INTEGER NOT NULL,
                tag_id INTEGER NOT NULL,
                PRIMARY KEY (video_id, tag_id),
                FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
                FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS bookmarks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                video_id INTEGER NOT NULL,
                time_sec REAL NOT NULL,
                label TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_bookmarks_video ON bookmarks(video_id, time_sec)")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS watch_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                video_id INTEGER NOT NULL,
                watched_at TEXT NOT NULL,
                FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_history_time ON watch_history(watched_at DESC)")

        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS app_prefs (
                k TEXT PRIMARY KEY,
                v TEXT NOT NULL
            )
            """.trimIndent()
        )

        val defaultTags = listOf(
            "深夜微醺" to "#d8b370",
            "节奏燃向" to "#e06d53",
            "画面惊艳" to "#7cb7b8",
            "轻松解压" to "#8ab87a",
            "经典重温" to "#c98bb9",
            "私藏心头好" to "#e29578",
        )
        for ((name, color) in defaultTags) {
            db.execSQL("INSERT OR IGNORE INTO tags (name, color) VALUES (?, ?)", arrayOf(name, color))
        }
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Future schema migrations
    }

    private fun nowIso(): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(Date())

    private fun formatDate(epochSec: Double, pattern: String): String {
        if (epochSec <= 0.0) return ""
        return try {
            SimpleDateFormat(pattern, Locale.US).format(Date((epochSec * 1000.0).toLong()))
        } catch (_: Exception) {
            ""
        }
    }

    private fun parseDateToEpochSec(yyyyMmDd: String): Double? {
        return try {
            val sdf = SimpleDateFormat("yyyy-MM-dd", Locale.US)
            sdf.isLenient = false
            val dt = sdf.parse(yyyyMmDd) ?: return null
            dt.time / 1000.0
        } catch (_: Exception) {
            null
        }
    }

    fun getExcludedFolders(): Set<String> {
        val db = readableDatabase
        db.rawQuery("SELECT v FROM app_prefs WHERE k='excluded_folders'", null).use { c ->
            if (!c.moveToFirst()) return emptySet()
            return try {
                val arr = JSONArray(c.getString(0))
                val set = LinkedHashSet<String>()
                for (i in 0 until arr.length()) {
                    val s = arr.optString(i, "").trim()
                    if (s.isNotEmpty()) set.add(s)
                }
                set
            } catch (_: Exception) {
                emptySet()
            }
        }
    }

    fun setExcludedFolders(folders: List<String>) {
        val arr = JSONArray()
        folders.map { it.trim() }.filter { it.isNotEmpty() }.distinct().forEach { arr.put(it) }
        val cv = ContentValues().apply {
            put("k", "excluded_folders")
            put("v", arr.toString())
        }
        writableDatabase.insertWithOnConflict("app_prefs", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    data class SyncResult(val added: Int, val updated: Int, val missing: Int, val total: Int)

    fun syncScannedVideos(scanned: List<ScannedVideo>): SyncResult {
        val db = writableDatabase
        val now = nowIso()
        var added = 0
        var updated = 0
        var missingCount = 0

        data class ExistingRow(
            val id: Long,
            val contentUri: String,
            val absPath: String,
            val sizeBytes: Long,
            val mtime: Double,
            val ctime: Double,
            val duration: Double,
            val width: Int,
            val height: Int,
            val missing: Int,
        )

        val existing = HashMap<String, ExistingRow>(scanned.size + 16)
        db.rawQuery(
            "SELECT id, rel_path, content_uri, abs_path, size_bytes, mtime, ctime, duration, width, height, missing FROM videos",
            null
        ).use { c ->
            while (c.moveToNext()) {
                existing[c.getString(1)] = ExistingRow(
                    id = c.getLong(0),
                    contentUri = c.getString(2),
                    absPath = c.getString(3),
                    sizeBytes = c.getLong(4),
                    mtime = c.getDouble(5),
                    ctime = c.getDouble(6),
                    duration = c.getDouble(7),
                    width = c.getInt(8),
                    height = c.getInt(9),
                    missing = c.getInt(10),
                )
            }
        }

        val foundKeys = HashSet<String>(scanned.size * 2)
        db.beginTransaction()
        try {
            for (v in scanned) {
                foundKeys.add(v.relPath)
                val old = existing[v.relPath]
                if (old == null) {
                    val cv = ContentValues().apply {
                        put("media_store_id", v.mediaStoreId)
                        put("content_uri", v.contentUri)
                        put("rel_path", v.relPath)
                        put("abs_path", v.absPath)
                        put("filename", v.filename)
                        put("title", v.title)
                        put("folder_raw", v.folderRaw)
                        put("folder_code", v.folderCode)
                        put("collection_name", v.collectionName)
                        put("subfolder", v.subfolder)
                        put("size_bytes", v.sizeBytes)
                        put("mtime", v.mtime)
                        put("ctime", v.ctime)
                        put("placed_month", v.placedMonth)
                        put("duration", v.duration)
                        put("width", v.width)
                        put("height", v.height)
                        put("added_at", now)
                        put("missing", 0)
                    }
                    db.insertWithOnConflict("videos", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
                    added++
                } else {
                    val needsUpdate = old.contentUri != v.contentUri ||
                        old.absPath != v.absPath ||
                        old.sizeBytes != v.sizeBytes ||
                        abs(old.mtime - v.mtime) > 1.0 ||
                        abs(old.ctime - v.ctime) > 1.0 ||
                        (old.duration <= 0.0 && v.duration > 0.0) ||
                        (old.width == 0 && v.width > 0) ||
                        old.missing == 1
                    if (needsUpdate) {
                        val cv = ContentValues().apply {
                            put("media_store_id", v.mediaStoreId)
                            put("content_uri", v.contentUri)
                            put("abs_path", v.absPath)
                            put("filename", v.filename)
                            put("title", v.title)
                            put("folder_raw", v.folderRaw)
                            put("folder_code", v.folderCode)
                            put("collection_name", v.collectionName)
                            put("subfolder", v.subfolder)
                            put("size_bytes", v.sizeBytes)
                            put("mtime", v.mtime)
                            put("ctime", v.ctime)
                            put("placed_month", v.placedMonth)
                            if (v.duration > 0.0) put("duration", v.duration)
                            if (v.width > 0) put("width", v.width)
                            if (v.height > 0) put("height", v.height)
                            put("missing", 0)
                        }
                        db.update("videos", cv, "id=?", arrayOf(old.id.toString()))
                        updated++
                    }
                }
            }

            for ((relPath, old) in existing) {
                if (relPath !in foundKeys && old.missing == 0) {
                    db.execSQL("UPDATE videos SET missing=1 WHERE id=?", arrayOf(old.id))
                    missingCount++
                }
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }

        val total = scalarLong(db, "SELECT COUNT(*) FROM videos WHERE missing=0").toInt()
        return SyncResult(added, updated, missingCount, total)
    }

    private fun scalarLong(db: SQLiteDatabase, sql: String, args: Array<String>? = null): Long {
        db.rawQuery(sql, args).use { c ->
            return if (c.moveToFirst()) c.getLong(0) else 0L
        }
    }

    private fun readVideoRow(c: Cursor): JSONObject {
        val obj = JSONObject()
        val id = c.getLong(c.getColumnIndexOrThrow("id"))
        obj.put("id", id)
        obj.put("media_store_id", c.getLong(c.getColumnIndexOrThrow("media_store_id")))
        obj.put("content_uri", c.getString(c.getColumnIndexOrThrow("content_uri")) ?: "")
        obj.put("rel_path", c.getString(c.getColumnIndexOrThrow("rel_path")) ?: "")
        obj.put("abs_path", c.getString(c.getColumnIndexOrThrow("abs_path")) ?: "")
        obj.put("filename", c.getString(c.getColumnIndexOrThrow("filename")) ?: "")
        obj.put("title", c.getString(c.getColumnIndexOrThrow("title")) ?: "")
        obj.put("folder_raw", c.getString(c.getColumnIndexOrThrow("folder_raw")) ?: "")
        obj.put("folder_code", c.getString(c.getColumnIndexOrThrow("folder_code")) ?: "")
        obj.put("collection_name", c.getString(c.getColumnIndexOrThrow("collection_name")) ?: "")
        obj.put("subfolder", c.getString(c.getColumnIndexOrThrow("subfolder")) ?: "")
        obj.put("size_bytes", c.getLong(c.getColumnIndexOrThrow("size_bytes")))
        obj.put("mtime", c.getDouble(c.getColumnIndexOrThrow("mtime")))
        val ctime = c.getDouble(c.getColumnIndexOrThrow("ctime"))
        obj.put("ctime", ctime)
        var placedMonth = c.getString(c.getColumnIndexOrThrow("placed_month")) ?: ""
        if (placedMonth.isEmpty() && ctime > 0.0) {
            placedMonth = formatDate(ctime, "yyyy-MM")
        }
        obj.put("placed_month", placedMonth)
        obj.put("placed_at", formatDate(ctime, "yyyy-MM-dd HH:mm"))
        obj.put("placed_date", formatDate(ctime, "yyyy-MM-dd"))
        obj.put("duration", c.getDouble(c.getColumnIndexOrThrow("duration")))
        obj.put("width", c.getInt(c.getColumnIndexOrThrow("width")))
        obj.put("height", c.getInt(c.getColumnIndexOrThrow("height")))
        obj.put("watched_count", c.getInt(c.getColumnIndexOrThrow("watched_count")))
        val lastWatchedIdx = c.getColumnIndexOrThrow("last_watched_at")
        val lastWatched = if (c.isNull(lastWatchedIdx)) null else c.getString(lastWatchedIdx)
        obj.put("last_watched_at", lastWatched ?: JSONObject.NULL)
        obj.put("rating", c.getInt(c.getColumnIndexOrThrow("rating")))
        obj.put("is_favorite", c.getInt(c.getColumnIndexOrThrow("is_favorite")))
        obj.put("note", c.getString(c.getColumnIndexOrThrow("note")) ?: "")
        val customTsIdx = c.getColumnIndexOrThrow("custom_thumb_ts")
        if (c.isNull(customTsIdx)) obj.put("custom_thumb_ts", JSONObject.NULL)
        else obj.put("custom_thumb_ts", c.getDouble(customTsIdx))
        obj.put("thumb_version", c.getInt(c.getColumnIndexOrThrow("thumb_version")))
        obj.put("added_at", c.getString(c.getColumnIndexOrThrow("added_at")) ?: "")
        obj.put("missing", c.getInt(c.getColumnIndexOrThrow("missing")))
        obj.put("has_cached_thumb", File(thumbDir, "$id.jpg").exists())

        var dustyDays: Any = JSONObject.NULL
        if (!lastWatched.isNullOrEmpty()) {
            try {
                val dt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).parse(lastWatched)
                if (dt != null) {
                    val days = ((System.currentTimeMillis() - dt.time) / 86400000L).toInt()
                    dustyDays = max(0, days)
                }
            } catch (_: Exception) {
            }
        }
        obj.put("dusty_days", dustyDays)
        return obj
    }

    private fun enrichVideos(db: SQLiteDatabase, list: List<JSONObject>): JSONArray {
        val out = JSONArray()
        if (list.isEmpty()) return out

        val ids = list.map { it.getLong("id") }
        val ph = ids.joinToString(",") { "?" }
        val idArgs = ids.map { it.toString() }.toTypedArray()

        val tagMap = HashMap<Long, JSONArray>()
        ids.forEach { tagMap[it] = JSONArray() }
        db.rawQuery(
            """
            SELECT vt.video_id, t.id, t.name, t.color
            FROM video_tags vt
            JOIN tags t ON t.id = vt.tag_id
            WHERE vt.video_id IN ($ph)
            ORDER BY t.id
            """.trimIndent(),
            idArgs
        ).use { c ->
            while (c.moveToNext()) {
                val vid = c.getLong(0)
                val tObj = JSONObject()
                    .put("id", c.getLong(1))
                    .put("name", c.getString(2))
                    .put("color", c.getString(3))
                tagMap[vid]?.put(tObj)
            }
        }

        val bmMap = HashMap<Long, Int>()
        db.rawQuery(
            "SELECT video_id, COUNT(*) FROM bookmarks WHERE video_id IN ($ph) GROUP BY video_id",
            idArgs
        ).use { c ->
            while (c.moveToNext()) {
                bmMap[c.getLong(0)] = c.getInt(1)
            }
        }

        for (v in list) {
            val id = v.getLong("id")
            v.put("tags", tagMap[id] ?: JSONArray())
            v.put("bookmark_count", bmMap[id] ?: 0)
            out.put(v)
        }
        return out
    }

    data class VideoMediaRef(
        val id: Long,
        val contentUri: String,
        val absPath: String,
        val filename: String,
        val duration: Double,
        val width: Int,
        val height: Int,
        val customThumbTs: Double?,
    )

    fun getVideoMediaRef(videoId: Long): VideoMediaRef? {
        val db = readableDatabase
        db.rawQuery(
            "SELECT id, content_uri, abs_path, filename, duration, width, height, custom_thumb_ts FROM videos WHERE id=?",
            arrayOf(videoId.toString())
        ).use { c ->
            if (!c.moveToFirst()) return null
            return VideoMediaRef(
                id = c.getLong(0),
                contentUri = c.getString(1) ?: "",
                absPath = c.getString(2) ?: "",
                filename = c.getString(3) ?: "",
                duration = c.getDouble(4),
                width = c.getInt(5),
                height = c.getInt(6),
                customThumbTs = if (c.isNull(7)) null else c.getDouble(7),
            )
        }
    }

    fun updateVideoMeta(videoId: Long, duration: Double, width: Int, height: Int) {
        val cv = ContentValues().apply {
            if (duration > 0.0) put("duration", duration)
            if (width > 0) put("width", width)
            if (height > 0) put("height", height)
        }
        if (cv.size() > 0) {
            writableDatabase.update("videos", cv, "id=?", arrayOf(videoId.toString()))
        }
    }

    fun bumpCustomThumb(videoId: Long, ts: Double) {
        writableDatabase.execSQL(
            "UPDATE videos SET custom_thumb_ts=?, thumb_version=thumb_version+1 WHERE id=?",
            arrayOf(ts, videoId)
        )
    }

    fun getVideoDetail(videoId: Long): JSONObject? {
        val db = readableDatabase
        val rows = ArrayList<JSONObject>(1)
        db.rawQuery("SELECT * FROM videos WHERE id=?", arrayOf(videoId.toString())).use { c ->
            if (c.moveToFirst()) rows.add(readVideoRow(c))
        }
        if (rows.isEmpty()) return null
        val item = enrichVideos(db, rows).getJSONObject(0)
        val bms = JSONArray()
        db.rawQuery(
            "SELECT id, video_id, time_sec, label, created_at FROM bookmarks WHERE video_id=? ORDER BY time_sec ASC",
            arrayOf(videoId.toString())
        ).use { c ->
            while (c.moveToNext()) {
                bms.put(
                    JSONObject()
                        .put("id", c.getLong(0))
                        .put("video_id", c.getLong(1))
                        .put("time_sec", c.getDouble(2))
                        .put("label", c.getString(3))
                        .put("created_at", c.getString(4))
                )
            }
        }
        item.put("bookmarks", bms)
        return item
    }

    fun getStats(scanInfo: JSONObject, prewarmState: JSONObject): JSONObject {
        val db = readableDatabase
        val stats = JSONObject()
        db.rawQuery(
            """
            SELECT
                COUNT(*) AS total_videos,
                COUNT(DISTINCT folder_raw) AS total_collections,
                COALESCE(SUM(CASE WHEN watched_count > 0 THEN 1 ELSE 0 END), 0) AS watched_videos,
                COALESCE(SUM(CASE WHEN watched_count = 0 THEN 1 ELSE 0 END), 0) AS unwatched_videos,
                COALESCE(SUM(CASE WHEN is_favorite = 1 THEN 1 ELSE 0 END), 0) AS favorite_videos,
                COALESCE(SUM(CASE WHEN rating >= 4 THEN 1 ELSE 0 END), 0) AS high_rated_videos,
                COALESCE(SUM(CASE WHEN note != '' THEN 1 ELSE 0 END), 0) AS noted_videos,
                COALESCE(SUM(watched_count), 0) AS total_plays,
                COALESCE(SUM(size_bytes), 0) AS total_size_bytes
            FROM videos
            WHERE missing = 0
            """.trimIndent(),
            null
        ).use { c ->
            if (c.moveToFirst()) {
                stats.put("total_videos", c.getInt(0))
                stats.put("total_collections", c.getInt(1))
                stats.put("watched_videos", c.getInt(2))
                stats.put("unwatched_videos", c.getInt(3))
                stats.put("favorite_videos", c.getInt(4))
                stats.put("high_rated_videos", c.getInt(5))
                stats.put("noted_videos", c.getInt(6))
                stats.put("total_plays", c.getInt(7))
                stats.put("total_size_bytes", c.getLong(8))
            }
        }

        stats.put("total_bookmarks", scalarLong(db, "SELECT COUNT(*) FROM bookmarks"))
        stats.put(
            "journal_videos",
            scalarLong(
                db,
                "SELECT COUNT(*) FROM videos v WHERE v.missing = 0 AND (v.note != '' OR EXISTS (SELECT 1 FROM bookmarks b WHERE b.video_id = v.id))"
            )
        )

        val recentRows = ArrayList<JSONObject>()
        db.rawQuery(
            "SELECT * FROM videos WHERE missing = 0 AND last_watched_at IS NOT NULL ORDER BY last_watched_at DESC LIMIT 8",
            null
        ).use { c ->
            while (c.moveToNext()) recentRows.add(readVideoRow(c))
        }
        stats.put("recent", enrichVideos(db, recentRows))

        val months = JSONArray()
        db.rawQuery(
            "SELECT placed_month, COUNT(*) FROM videos WHERE missing = 0 AND placed_month != '' GROUP BY placed_month ORDER BY placed_month DESC",
            null
        ).use { c ->
            while (c.moveToNext()) {
                months.put(JSONObject().put("month", c.getString(0)).put("count", c.getInt(1)))
            }
        }
        stats.put("months", months)

        val cachedThumbs = thumbDir.listFiles { f -> f.isFile && f.name.endsWith(".jpg") }?.size ?: 0
        stats.put("cached_thumbs", cachedThumbs)
        stats.put("prewarm", prewarmState)
        stats.put("scan", scanInfo)
        stats.put("media_root", "Android MediaStore")
        stats.put("platform", "android")
        return stats
    }

    fun getCollections(sort: String): JSONObject {
        val orderSql = when (sort) {
            "count" -> "video_count DESC, folder_raw ASC"
            "name" -> "collection_name ASC"
            "watched" -> "watched_count DESC, video_count DESC"
            "unwatched" -> "(video_count - watched_count) DESC, folder_raw ASC"
            else -> "folder_raw ASC"
        }

        val db = readableDatabase
        val sampleMap = HashMap<String, MutableList<Long>>()
        db.rawQuery(
            "SELECT folder_raw, id FROM videos WHERE missing = 0 ORDER BY folder_raw ASC, is_favorite DESC, rating DESC, id ASC",
            null
        ).use { c ->
            while (c.moveToNext()) {
                val folder = c.getString(0)
                val list = sampleMap.getOrPut(folder) { ArrayList(4) }
                if (list.size < 4) list.add(c.getLong(1))
            }
        }

        val collections = JSONArray()
        db.rawQuery(
            """
            SELECT
                folder_raw,
                folder_code,
                collection_name,
                COUNT(*) AS video_count,
                COALESCE(SUM(CASE WHEN watched_count > 0 THEN 1 ELSE 0 END), 0) AS watched_count,
                COALESCE(SUM(CASE WHEN is_favorite = 1 THEN 1 ELSE 0 END), 0) AS favorite_count,
                MAX(last_watched_at) AS last_watched_at,
                MIN(id) AS sample_video_id,
                COALESCE(SUM(size_bytes), 0) AS total_size
            FROM videos
            WHERE missing = 0
            GROUP BY folder_raw
            ORDER BY $orderSql
            """.trimIndent(),
            null
        ).use { c ->
            while (c.moveToNext()) {
                val folder = c.getString(0)
                val sampleId = c.getLong(7)
                val samplesArr = JSONArray()
                (sampleMap[folder] ?: listOf(sampleId)).forEach { samplesArr.put(it) }
                collections.put(
                    JSONObject()
                        .put("folder_raw", folder)
                        .put("folder_code", c.getString(1) ?: "")
                        .put("collection_name", c.getString(2) ?: folder)
                        .put("video_count", c.getInt(3))
                        .put("watched_count", c.getInt(4))
                        .put("favorite_count", c.getInt(5))
                        .put("last_watched_at", if (c.isNull(6)) JSONObject.NULL else c.getString(6))
                        .put("sample_video_id", sampleId)
                        .put("sample_video_ids", samplesArr)
                        .put("total_size", c.getLong(8))
                )
            }
        }
        return JSONObject().put("collections", collections)
    }

    private fun buildScopeWhere(params: Map<String, String>): Pair<String, ArrayList<String>> {
        val clauses = ArrayList<String>()
        val args = ArrayList<String>()
        clauses.add("v.missing = 0")

        val q = (params["q"] ?: "").trim()
        if (q.isNotEmpty()) {
            clauses.add("(v.title LIKE ? OR v.collection_name LIKE ? OR v.folder_raw LIKE ? OR v.note LIKE ?)")
            val like = "%$q%"
            args.add(like); args.add(like); args.add(like); args.add(like)
        }

        val collection = (params["collection"] ?: "").trim()
        if (collection.isNotEmpty()) {
            clauses.add("v.folder_raw = ?")
            args.add(collection)
        }

        val month = (params["month"] ?: "").trim()
        if (Regex("^\\d{4}-\\d{2}$").matches(month)) {
            clauses.add("v.placed_month = ?")
            args.add(month)
        }

        val rangeDays = when ((params["date_range"] ?: "").trim()) {
            "1d" -> 1
            "7d" -> 7
            "30d" -> 30
            "90d" -> 90
            "365d" -> 365
            else -> null
        }
        if (rangeDays != null) {
            val cutoff = (System.currentTimeMillis() / 1000.0) - rangeDays * 86400.0
            clauses.add("v.ctime >= ?")
            args.add(cutoff.toString())
        }

        val dateFrom = (params["date_from"] ?: "").trim()
        if (Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(dateFrom)) {
            parseDateToEpochSec(dateFrom)?.let {
                clauses.add("v.ctime >= ?")
                args.add(it.toString())
            }
        }

        val dateTo = (params["date_to"] ?: "").trim()
        if (Regex("^\\d{4}-\\d{2}-\\d{2}$").matches(dateTo)) {
            parseDateToEpochSec(dateTo)?.let {
                clauses.add("v.ctime <= ?")
                args.add((it + 86399.999).toString())
            }
        }

        when ((params["filter"] ?: "all").trim()) {
            "unwatched" -> clauses.add("v.watched_count = 0")
            "dusty" -> clauses.add("(v.watched_count = 0 OR (v.last_watched_at IS NOT NULL AND julianday('now','localtime') - julianday(v.last_watched_at) >= 14))")
            "favorites" -> clauses.add("v.is_favorite = 1")
            "rated" -> clauses.add("v.rating >= 4")
            "journal" -> clauses.add("(v.note != '' OR EXISTS (SELECT 1 FROM bookmarks b WHERE b.video_id = v.id))")
            "recent" -> clauses.add("v.last_watched_at IS NOT NULL")
        }

        val tagId = (params["tag"] ?: "").trim()
        if (tagId.isNotEmpty() && tagId.all { it.isDigit() }) {
            clauses.add("EXISTS (SELECT 1 FROM video_tags vt WHERE vt.video_id = v.id AND vt.tag_id = ?)")
            args.add(tagId)
        }

        when ((params["duration"] ?: "").trim()) {
            "short" -> clauses.add("v.duration > 0 AND v.duration < 180")
            "medium" -> clauses.add("v.duration >= 180 AND v.duration <= 900")
            "long" -> clauses.add("v.duration > 900")
        }

        return clauses.joinToString(" AND ") to args
    }

    fun listVideos(qs: Map<String, String>): JSONObject {
        val (whereSql, args) = buildScopeWhere(qs)
        val page = max(1, qs["page"]?.toIntOrNull() ?: 1)
        val pageSize = min(120, max(12, qs["page_size"]?.toIntOrNull() ?: 36))
        val offset = (page - 1) * pageSize

        val sort = qs["sort"] ?: "newest_placed"
        val orderSql = if (sort == "random") {
            val sInt = qs["seed"]?.toIntOrNull() ?: 42
            "((v.id * 1103515245 + $sInt) & 2147483647) ASC"
        } else {
            when (sort) {
                "newest_placed" -> "v.ctime DESC, v.id DESC"
                "oldest_placed" -> "v.ctime ASC, v.id ASC"
                "title" -> "v.title ASC"
                "newest_file" -> "v.mtime DESC, v.id DESC"
                "last_watched" -> "CASE WHEN v.last_watched_at IS NULL THEN 1 ELSE 0 END, v.last_watched_at DESC"
                "most_watched" -> "v.watched_count DESC, v.last_watched_at DESC"
                "rating" -> "v.rating DESC, v.is_favorite DESC, v.watched_count DESC"
                "dusty" -> "v.watched_count ASC, CASE WHEN v.last_watched_at IS NULL THEN '' ELSE v.last_watched_at END ASC, v.ctime ASC"
                "size_desc" -> "v.size_bytes DESC"
                else -> "v.folder_raw ASC, v.title ASC"
            }
        }

        val db = readableDatabase
        val total = scalarLong(db, "SELECT COUNT(*) FROM videos v WHERE $whereSql", args.toTypedArray()).toInt()
        val rows = ArrayList<JSONObject>()
        val queryArgs = ArrayList(args).apply {
            add(pageSize.toString())
            add(offset.toString())
        }
        db.rawQuery(
            "SELECT v.* FROM videos v WHERE $whereSql ORDER BY $orderSql LIMIT ? OFFSET ?",
            queryArgs.toTypedArray()
        ).use { c ->
            while (c.moveToNext()) rows.add(readVideoRow(c))
        }

        val items = enrichVideos(db, rows)
        return JSONObject()
            .put("items", items)
            .put("total", total)
            .put("page", page)
            .put("page_size", pageSize)
            .put("total_pages", max(1, (total + pageSize - 1) / pageSize))
    }

    fun listTags(): JSONObject {
        val db = readableDatabase
        val arr = JSONArray()
        db.rawQuery(
            """
            SELECT t.id, t.name, t.color, COUNT(v.id) AS cnt
            FROM tags t
            LEFT JOIN video_tags vt ON vt.tag_id = t.id
            LEFT JOIN videos v ON v.id = vt.video_id AND v.missing = 0
            GROUP BY t.id
            ORDER BY t.id ASC
            """.trimIndent(),
            null
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(
                    JSONObject()
                        .put("id", c.getLong(0))
                        .put("name", c.getString(1))
                        .put("color", c.getString(2))
                        .put("count", c.getInt(3))
                )
            }
        }
        return JSONObject().put("tags", arr)
    }

    fun createTag(nameRaw: String, colorRaw: String): JSONObject {
        val name = nameRaw.trim()
        val color = colorRaw.trim().ifEmpty { "#d8b370" }
        if (name.isEmpty() || name.length > 24) {
            return JSONObject().put("error", "标签名需为 1-24 个字符")
        }
        val db = writableDatabase
        db.execSQL("INSERT OR IGNORE INTO tags (name, color) VALUES (?, ?)", arrayOf(name, color))
        db.rawQuery("SELECT id, name, color FROM tags WHERE name=?", arrayOf(name)).use { c ->
            if (c.moveToFirst()) {
                return JSONObject().put("ok", true).put(
                    "tag",
                    JSONObject().put("id", c.getLong(0)).put("name", c.getString(1)).put("color", c.getString(2))
                )
            }
        }
        return JSONObject().put("error", "创建标签失败")
    }

    fun deleteTag(tagId: Long): JSONObject {
        writableDatabase.execSQL("DELETE FROM tags WHERE id=?", arrayOf(tagId))
        return JSONObject().put("ok", true)
    }

    fun patchVideo(videoId: Long, body: JSONObject): JSONObject? {
        val db = writableDatabase
        if (scalarLong(db, "SELECT COUNT(*) FROM videos WHERE id=?", arrayOf(videoId.toString())) == 0L) {
            return null
        }
        val cv = ContentValues()
        if (body.has("rating")) {
            val rating = min(5, max(0, body.optInt("rating", 0)))
            cv.put("rating", rating)
        }
        if (body.has("is_favorite")) {
            val fav = if (body.optBoolean("is_favorite", false) || body.optInt("is_favorite", 0) == 1) 1 else 0
            cv.put("is_favorite", fav)
        }
        if (body.has("note")) {
            cv.put("note", body.optString("note", ""))
        }
        if (cv.size() > 0) {
            db.update("videos", cv, "id=?", arrayOf(videoId.toString()))
        }
        if (body.has("tag_ids")) {
            val arr = body.optJSONArray("tag_ids")
            if (arr != null) {
                db.execSQL("DELETE FROM video_tags WHERE video_id=?", arrayOf(videoId))
                for (i in 0 until arr.length()) {
                    val tid = arr.optLong(i, -1)
                    if (tid > 0) {
                        db.execSQL("INSERT OR IGNORE INTO video_tags (video_id, tag_id) VALUES (?, ?)", arrayOf(videoId, tid))
                    }
                }
            }
        }
        val detail = getVideoDetail(videoId) ?: return null
        return JSONObject().put("ok", true).put("video", detail)
    }

    fun recordWatch(videoId: Long): JSONObject {
        val now = nowIso()
        val db = writableDatabase
        db.execSQL(
            "UPDATE videos SET watched_count = watched_count + 1, last_watched_at = ? WHERE id = ?",
            arrayOf(now, videoId)
        )
        db.execSQL("INSERT INTO watch_history (video_id, watched_at) VALUES (?, ?)", arrayOf(videoId, now))
        return JSONObject().put("ok", true).put("video", getVideoDetail(videoId))
    }

    fun addBookmark(videoId: Long, timeSec: Double, labelRaw: String): JSONObject {
        val ts = max(0.0, timeSec)
        val label = labelRaw.trim().ifEmpty { "高能时刻" }
        val now = nowIso()
        val cv = ContentValues().apply {
            put("video_id", videoId)
            put("time_sec", ts)
            put("label", label)
            put("created_at", now)
        }
        val bmId = writableDatabase.insert("bookmarks", null, cv)
        return JSONObject().put("ok", true).put(
            "bookmark",
            JSONObject()
                .put("id", bmId)
                .put("video_id", videoId)
                .put("time_sec", ts)
                .put("label", label)
                .put("created_at", now)
        )
    }

    fun deleteBookmark(bmId: Long): JSONObject {
        writableDatabase.execSQL("DELETE FROM bookmarks WHERE id=?", arrayOf(bmId))
        return JSONObject().put("ok", true)
    }

    fun deleteVideoRecord(videoId: Long) {
        writableDatabase.execSQL("DELETE FROM videos WHERE id=?", arrayOf(videoId))
        File(thumbDir, "$videoId.jpg").delete()
    }

    fun getVideoIdsForPrewarm(collectionRaw: String): List<Long> {
        val db = readableDatabase
        val ids = ArrayList<Long>()
        val sql = if (collectionRaw.isNotEmpty()) {
            "SELECT id FROM videos WHERE missing=0 AND folder_raw=? ORDER BY id"
        } else {
            "SELECT id FROM videos WHERE missing=0 ORDER BY id"
        }
        val args = if (collectionRaw.isNotEmpty()) arrayOf(collectionRaw) else null
        db.rawQuery(sql, args).use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                if (!File(thumbDir, "$id.jpg").exists()) ids.add(id)
            }
        }
        return ids
    }

    private fun jsonToScopeMap(body: JSONObject): Map<String, String> {
        val map = HashMap<String, String>()
        for (key in listOf("collection", "tag", "month", "date_range", "date_from", "date_to", "q", "filter")) {
            val v = body.optString(key, "").trim()
            if (v.isNotEmpty() && v != "null") map[key] = v
        }
        return map
    }

    fun pickBlindbox(body: JSONObject, ensureThumb: (Long) -> Unit): JSONObject {
        val mode = body.optString("mode", "dusty").trim().ifEmpty { "dusty" }
        val scopeMap = jsonToScopeMap(body)
        val (baseWhere, args) = buildScopeWhere(scopeMap)

        val exclArr = body.optJSONArray("exclude_ids")
        val exclIds = ArrayList<String>()
        if (exclArr != null) {
            val start = max(0, exclArr.length() - 50)
            for (i in start until exclArr.length()) {
                val id = exclArr.optLong(i, -1)
                if (id > 0) exclIds.add(id.toString())
            }
        }
        val whereWithExcl = if (exclIds.isNotEmpty()) {
            args.addAll(exclIds)
            "$baseWhere AND v.id NOT IN (${exclIds.joinToString(",") { "?" }})"
        } else {
            baseWhere
        }

        val extraClause = when (mode) {
            "dusty" -> " AND v.watched_count = 0"
            "revisit" -> " AND (v.is_favorite = 1 OR v.rating >= 4)"
            "long_ago" -> " AND v.watched_count > 0"
            else -> ""
        }

        val db = readableDatabase
        var pickedId: Long? = null
        var fallbackUsed = false

        fun queryOne(sql: String): Long? {
            db.rawQuery(sql, args.toTypedArray()).use { c ->
                return if (c.moveToFirst()) c.getLong(0) else null
            }
        }

        pickedId = if (mode == "long_ago") {
            queryOne(
                "SELECT id FROM (SELECT v.id FROM videos v WHERE $whereWithExcl$extraClause ORDER BY v.last_watched_at ASC LIMIT 40) ORDER BY RANDOM() LIMIT 1"
            )
        } else {
            queryOne("SELECT v.id FROM videos v WHERE $whereWithExcl$extraClause ORDER BY RANDOM() LIMIT 1")
        }

        if (pickedId == null && extraClause.isNotEmpty()) {
            fallbackUsed = true
            pickedId = queryOne("SELECT v.id FROM videos v WHERE $whereWithExcl ORDER BY RANDOM() LIMIT 1")
        }
        if (pickedId == null) {
            return JSONObject().put("ok", false).put("error", "当前筛选条件下没有可抽取的影片")
        }

        ensureThumb(pickedId)
        val fresh = getVideoDetail(pickedId)
            ?: return JSONObject().put("ok", false).put("error", "影片不存在")

        val watchedCount = fresh.optInt("watched_count", 0)
        val dustyDays = if (fresh.isNull("dusty_days")) null else fresh.optInt("dusty_days", 0)
        val isFav = fresh.optInt("is_favorite", 0) == 1
        val ribbon = when {
            watchedCount == 0 -> "✨ 首次启封 · 未拆封珍藏"
            dustyDays != null && dustyDays >= 30 -> "🕰️ 尘封 $dustyDays 天 · 久别重逢"
            isFav -> "❤️ 私藏心头好 · 第 ${watchedCount + 1} 次重映"
            else -> "🎞️ 特别加映 · 已观赏 $watchedCount 次"
        }

        val md5 = MessageDigest.getInstance("MD5")
            .digest("$pickedId-${System.currentTimeMillis()}".toByteArray())
            .joinToString("") { "%02X".format(it) }
            .take(6)

        val screenedAt = SimpleDateFormat("yyyy.MM.dd · HH:mm", Locale.US).format(Date())
        return JSONObject()
            .put("ok", true)
            .put(
                "ticket",
                JSONObject()
                    .put("ticket_no", "VC-$md5")
                    .put("ribbon", ribbon)
                    .put("mode", mode)
                    .put("fallback_used", fallbackUsed)
                    .put("screened_at", screenedAt)
                    .put("video", fresh)
            )
    }

    fun pickFeed(body: JSONObject): JSONObject {
        val mode = body.optString("mode", "random").trim().ifEmpty { "random" }
        val limit = min(40, max(1, body.optInt("limit", 18)))
        val scopeMap = jsonToScopeMap(body)
        val (scopeWhere, scopeArgs) = buildScopeWhere(scopeMap)

        val exclArr = body.optJSONArray("exclude_ids")
        val exclIds = ArrayList<String>()
        if (exclArr != null) {
            val start = max(0, exclArr.length() - 200)
            for (i in start until exclArr.length()) {
                val id = exclArr.optLong(i, -1)
                if (id > 0) exclIds.add(id.toString())
            }
        }

        val extra = when (mode) {
            "dusty" -> " AND v.watched_count = 0"
            "favorites" -> " AND (v.is_favorite = 1 OR v.rating >= 4)"
            else -> ""
        }

        val db = readableDatabase
        var totalInScope = scalarLong(
            db,
            "SELECT COUNT(*) FROM videos v WHERE $scopeWhere$extra",
            scopeArgs.toTypedArray()
        ).toInt()

        val withExclArgs = ArrayList(scopeArgs)
        val withExclWhere = if (exclIds.isNotEmpty()) {
            withExclArgs.addAll(exclIds)
            "$scopeWhere AND v.id NOT IN (${exclIds.joinToString(",") { "?" }})"
        } else {
            scopeWhere
        }

        fun fetchRows(where: String, baseArgs: List<String>, extraSql: String): ArrayList<JSONObject> {
            val list = ArrayList<JSONObject>()
            val fullArgs = ArrayList(baseArgs).apply { add(limit.toString()) }
            db.rawQuery(
                "SELECT v.* FROM videos v WHERE $where$extraSql ORDER BY RANDOM() LIMIT ?",
                fullArgs.toTypedArray()
            ).use { c ->
                while (c.moveToNext()) list.add(readVideoRow(c))
            }
            return list
        }

        var rows = fetchRows(withExclWhere, withExclArgs, extra)
        var loopedScope = false
        if (rows.isEmpty() && exclIds.isNotEmpty() && totalInScope > 0) {
            loopedScope = true
            rows = fetchRows(scopeWhere, scopeArgs, extra)
        }
        if (rows.isEmpty() && extra.isNotEmpty()) {
            rows = fetchRows(scopeWhere, scopeArgs, "")
            totalInScope = scalarLong(
                db,
                "SELECT COUNT(*) FROM videos v WHERE $scopeWhere",
                scopeArgs.toTypedArray()
            ).toInt()
        }

        return JSONObject()
            .put("ok", true)
            .put("items", enrichVideos(db, rows))
            .put("total_in_scope", totalInScope)
            .put("looped_scope", loopedScope)
    }
}
