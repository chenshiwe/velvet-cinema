package com.velvetcinema.app

import android.content.ContentUris
import android.content.Context
import android.os.Build
import android.provider.MediaStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MediaScanner(
    private val context: Context,
    private val db: CinemaDatabase,
) {
    private val folderCodeRegex = Regex("^(\\d{1,4})[_\\-\\s.]+(.+)$")
    private val scanLock = Any()

    @Volatile
    var lastScanInfo: JSONObject = JSONObject()
        .put("last_scan_at", JSONObject.NULL)
        .put("added", 0)
        .put("updated", 0)
        .put("missing", 0)
        .put("total", 0)
        .put("elapsed_ms", 0)

    private fun parseFolderName(raw: String): Pair<String, String> {
        val trimmed = raw.trim().ifEmpty { "手机视频" }
        val m = folderCodeRegex.matchEntire(trimmed)
        return if (m != null) {
            m.groupValues[1] to m.groupValues[2].trim()
        } else {
            "" to trimmed
        }
    }

    private fun cleanTitle(displayName: String, fallbackTitle: String): String {
        val base = displayName.substringBeforeLast('.', displayName).trim()
        return base.ifEmpty { fallbackTitle.trim().ifEmpty { displayName } }
    }

    private fun formatMonth(epochSec: Double): String {
        if (epochSec <= 0.0) return ""
        return try {
            SimpleDateFormat("yyyy-MM", Locale.US).format(Date((epochSec * 1000.0).toLong()))
        } catch (_: Exception) {
            ""
        }
    }

    private fun queryAllMediaStoreVideos(): List<ScannedVideo> {
        val result = ArrayList<ScannedVideo>()
        val projection = ArrayList<String>().apply {
            add(MediaStore.Video.Media._ID)
            add(MediaStore.Video.Media.DISPLAY_NAME)
            add(MediaStore.Video.Media.TITLE)
            add(MediaStore.Video.Media.SIZE)
            add(MediaStore.Video.Media.DURATION)
            add(MediaStore.Video.Media.WIDTH)
            add(MediaStore.Video.Media.HEIGHT)
            add(MediaStore.Video.Media.DATE_ADDED)
            add(MediaStore.Video.Media.DATE_MODIFIED)
            add(MediaStore.Video.Media.BUCKET_DISPLAY_NAME)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                add(MediaStore.Video.Media.RELATIVE_PATH)
            } else {
                @Suppress("DEPRECATION")
                add(MediaStore.Video.Media.DATA)
            }
        }.toTypedArray()

        val uri = MediaStore.Video.Media.EXTERNAL_CONTENT_URI
        val sortOrder = "${MediaStore.Video.Media.DATE_ADDED} DESC"

        try {
            context.contentResolver.query(uri, projection, null, null, sortOrder)?.use { c ->
                val idxId = c.getColumnIndexOrThrow(MediaStore.Video.Media._ID)
                val idxName = c.getColumnIndexOrThrow(MediaStore.Video.Media.DISPLAY_NAME)
                val idxTitle = c.getColumnIndexOrThrow(MediaStore.Video.Media.TITLE)
                val idxSize = c.getColumnIndexOrThrow(MediaStore.Video.Media.SIZE)
                val idxDur = c.getColumnIndexOrThrow(MediaStore.Video.Media.DURATION)
                val idxW = c.getColumnIndexOrThrow(MediaStore.Video.Media.WIDTH)
                val idxH = c.getColumnIndexOrThrow(MediaStore.Video.Media.HEIGHT)
                val idxAdded = c.getColumnIndexOrThrow(MediaStore.Video.Media.DATE_ADDED)
                val idxMod = c.getColumnIndexOrThrow(MediaStore.Video.Media.DATE_MODIFIED)
                val idxBucket = c.getColumnIndexOrThrow(MediaStore.Video.Media.BUCKET_DISPLAY_NAME)
                val idxPath = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    c.getColumnIndex(MediaStore.Video.Media.RELATIVE_PATH)
                } else {
                    @Suppress("DEPRECATION")
                    c.getColumnIndex(MediaStore.Video.Media.DATA)
                }

                while (c.moveToNext()) {
                    val mediaId = c.getLong(idxId)
                    val size = c.getLong(idxSize)
                    if (size <= 0L) continue

                    val filename = (c.getString(idxName) ?: "video_$mediaId.mp4").trim()
                    val fallbackTitle = (c.getString(idxTitle) ?: "").trim()
                    val bucketRaw = (c.getString(idxBucket) ?: "").trim().ifEmpty { "手机视频" }
                    val pathRaw = if (idxPath >= 0) (c.getString(idxPath) ?: "").trim() else ""

                    val contentUri = ContentUris.withAppendedId(uri, mediaId).toString()
                    val relDir = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        pathRaw.trimEnd('/')
                    } else {
                        File(pathRaw).parent ?: bucketRaw
                    }
                    val absPath = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        if (relDir.isNotEmpty()) "/sdcard/$relDir/$filename" else "/sdcard/$bucketRaw/$filename"
                    } else {
                        pathRaw.ifEmpty { "/sdcard/$bucketRaw/$filename" }
                    }
                    // Stable unique key combining relative path and filename
                    val relPathKey = if (relDir.isNotEmpty()) "$relDir/$filename" else "$bucketRaw/$filename"

                    val (folderCode, collectionName) = parseFolderName(bucketRaw)
                    val subfolder = if (relDir.isNotEmpty() && !relDir.equals(bucketRaw, ignoreCase = true)) {
                        relDir
                    } else {
                        ""
                    }

                    val durMs = c.getLong(idxDur)
                    val durationSec = if (durMs > 0L) durMs / 1000.0 else 0.0
                    val width = c.getInt(idxW)
                    val height = c.getInt(idxH)
                    val mtime = c.getLong(idxMod).toDouble()
                    val dateAdded = c.getLong(idxAdded).toDouble()
                    val ctime = if (dateAdded > 0.0) dateAdded else mtime
                    val placedMonth = formatMonth(ctime)

                    result.add(
                        ScannedVideo(
                            mediaStoreId = mediaId,
                            contentUri = contentUri,
                            relPath = relPathKey,
                            absPath = absPath,
                            filename = filename,
                            title = cleanTitle(filename, fallbackTitle),
                            folderRaw = bucketRaw,
                            folderCode = folderCode,
                            collectionName = collectionName,
                            subfolder = subfolder,
                            sizeBytes = size,
                            mtime = mtime,
                            ctime = ctime,
                            placedMonth = placedMonth,
                            duration = durationSec,
                            width = width,
                            height = height,
                        )
                    )
                }
            }
        } catch (_: SecurityException) {
            // Permission not granted yet
        } catch (_: Exception) {
            // Ignore malformed rows
        }
        return result
    }

    fun getAllDiscoveredFolders(): JSONObject {
        val all = queryAllMediaStoreVideos()
        val counts = LinkedHashMap<String, Int>()
        for (v in all) {
            counts[v.folderRaw] = (counts[v.folderRaw] ?: 0) + 1
        }
        val sorted = counts.entries.sortedByDescending { it.value }
        val foldersArr = JSONArray()
        for ((folder, cnt) in sorted) {
            foldersArr.put(JSONObject().put("folder_raw", folder).put("video_count", cnt))
        }
        val excludedArr = JSONArray()
        db.getExcludedFolders().forEach { excludedArr.put(it) }
        return JSONObject()
            .put("ok", true)
            .put("folders", foldersArr)
            .put("excluded_folders", excludedArr)
    }

    fun scanLibrary(): JSONObject = synchronized(scanLock) {
        val t0 = System.nanoTime()
        val excluded = db.getExcludedFolders()
        val all = queryAllMediaStoreVideos()
        val filtered = if (excluded.isEmpty()) all else all.filter { it.folderRaw !in excluded }

        val sync = db.syncScannedVideos(filtered)
        val elapsedMs = ((System.nanoTime() - t0) / 1_000_000L).toInt()
        val nowIso = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(Date())

        val info = JSONObject()
            .put("ok", true)
            .put("last_scan_at", nowIso)
            .put("added", sync.added)
            .put("updated", sync.updated)
            .put("missing", sync.missing)
            .put("total", sync.total)
            .put("elapsed_ms", elapsedMs)
            .put("media_root", "Android MediaStore")
        lastScanInfo = info
        info
    }
}
