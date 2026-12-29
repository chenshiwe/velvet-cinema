package com.velvetcinema.app

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.util.Size
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class ThumbnailManager(
    private val context: Context,
    private val db: CinemaDatabase,
) {
    private val thumbDir: File = File(context.cacheDir, "thumbs").apply { mkdirs() }
    private val sem = Semaphore(4)
    private val locks = ConcurrentHashMap<Long, Any>()
    private val prewarmExecutor = Executors.newSingleThreadExecutor()

    private val prewarmLock = Any()
    private var pwRunning = false
    private var pwTotal = 0
    private var pwDone = 0
    private var pwFailed = 0
    private var pwCollection = ""
    private var pwStopRequested = false

    fun getPrewarmState(): JSONObject = synchronized(prewarmLock) {
        JSONObject()
            .put("running", pwRunning)
            .put("total", pwTotal)
            .put("done", pwDone)
            .put("failed", pwFailed)
            .put("collection", pwCollection)
            .put("stop_requested", pwStopRequested)
    }

    fun startPrewarm(collectionRaw: String): JSONObject {
        val pending: List<Long>
        synchronized(prewarmLock) {
            if (pwRunning) {
                return JSONObject()
                    .put("ok", true)
                    .put("already_running", true)
                    .put("state", getPrewarmState())
            }
            pending = db.getVideoIdsForPrewarm(collectionRaw)
            pwRunning = true
            pwTotal = pending.size
            pwDone = 0
            pwFailed = 0
            pwCollection = collectionRaw.ifEmpty { "全部影片" }
            pwStopRequested = false
        }

        prewarmExecutor.execute {
            try {
                for (vidId in pending) {
                    val stop = synchronized(prewarmLock) { pwStopRequested }
                    if (stop) break
                    val file = ensureThumbnail(vidId, null)
                    synchronized(prewarmLock) {
                        if (file != null) pwDone++ else pwFailed++
                    }
                }
            } finally {
                synchronized(prewarmLock) {
                    pwRunning = false
                }
            }
        }
        return JSONObject().put("ok", true).put("state", getPrewarmState())
    }

    fun stopPrewarm(): JSONObject {
        synchronized(prewarmLock) {
            pwStopRequested = true
        }
        return JSONObject().put("ok", true).put("state", getPrewarmState())
    }

    private fun thumbFile(videoId: Long): File = File(thumbDir, "$videoId.jpg")

    private fun scaleBitmap(src: Bitmap, maxWidth: Int = 560): Bitmap {
        if (src.width <= maxWidth) return src
        val ratio = maxWidth.toFloat() / src.width.toFloat()
        val targetH = max(2, (src.height * ratio).roundToInt())
        val scaled = Bitmap.createScaledBitmap(src, maxWidth, targetH, true)
        if (scaled != src) src.recycle()
        return scaled
    }

    private fun saveBitmapJpg(bmp: Bitmap, outFile: File): Boolean {
        val tmp = File(outFile.parentFile, "${outFile.name}.tmp")
        return try {
            val scaled = scaleBitmap(bmp)
            FileOutputStream(tmp).use { fos ->
                scaled.compress(Bitmap.CompressFormat.JPEG, 84, fos)
            }
            if (!scaled.isRecycled) scaled.recycle()
            if (tmp.exists() && tmp.length() > 300) {
                if (outFile.exists()) outFile.delete()
                tmp.renameTo(outFile)
            } else {
                tmp.delete()
                false
            }
        } catch (_: Exception) {
            tmp.delete()
            false
        }
    }

    fun ensureThumbnail(videoId: Long, forceTsSec: Double? = null): File? {
        val outFile = thumbFile(videoId)
        if (forceTsSec == null && outFile.exists() && outFile.length() > 300) {
            return outFile
        }

        val lock = locks.getOrPut(videoId) { Any() }
        synchronized(lock) {
            if (forceTsSec == null && outFile.exists() && outFile.length() > 300) {
                return outFile
            }
            val ref = db.getVideoMediaRef(videoId) ?: return null
            if (ref.contentUri.isEmpty()) return null
            val uri = Uri.parse(ref.contentUri)

            sem.acquire()
            try {
                // Fast OS thumbnail path for default cover on Android 10+ when no custom timestamp
                if (forceTsSec == null && ref.customThumbTs == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    try {
                        val fastBmp = context.contentResolver.loadThumbnail(uri, Size(560, 560), null)
                        if (saveBitmapJpg(fastBmp, outFile)) {
                            return outFile
                        }
                    } catch (_: Exception) {
                        // Fall through to MediaMetadataRetriever
                    }
                }

                val retriever = MediaMetadataRetriever()
                try {
                    retriever.setDataSource(context, uri)
                    var dur = ref.duration
                    var w = ref.width
                    var h = ref.height
                    if (dur <= 0.0 || w == 0) {
                        val durMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                        val mw = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
                        val mh = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
                        val rot = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
                        if (durMs > 0L) dur = durMs / 1000.0
                        if (mw > 0 && mh > 0) {
                            if (rot == 90 || rot == 270) {
                                w = mh; h = mw
                            } else {
                                w = mw; h = mh
                            }
                        }
                        if (dur > 0.0 || w > 0) {
                            db.updateVideoMeta(videoId, dur, w, h)
                        }
                    }

                    val ts = when {
                        forceTsSec != null -> if (dur > 0.0) max(0.0, min(forceTsSec, max(0.0, dur - 0.3))) else max(0.0, forceTsSec)
                        ref.customThumbTs != null -> max(0.0, ref.customThumbTs)
                        dur > 4.0 -> min(max(dur * 0.22, 1.5), 25.0)
                        dur > 1.0 -> dur * 0.4
                        else -> 0.0
                    }

                    val frame = retriever.getFrameAtTime((ts * 1_000_000.0).toLong(), MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                        ?: retriever.getFrameAtTime(500_000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                        ?: retriever.getFrameAtTime(0L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)

                    if (frame != null && saveBitmapJpg(frame, outFile)) {
                        if (forceTsSec != null) {
                            db.bumpCustomThumb(videoId, ts)
                        }
                        return outFile
                    }
                } catch (_: Exception) {
                } finally {
                    try {
                        retriever.release()
                    } catch (_: Exception) {
                    }
                }
                return null
            } finally {
                sem.release()
            }
        }
    }
}
