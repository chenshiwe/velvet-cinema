package com.velvetcinema.app

import android.content.Context
import android.net.Uri
import android.webkit.MimeTypeMap
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.util.Locale
import java.util.Random
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.min

interface NativeActionHost {
    fun openExternalVideo(contentUri: String, mimeType: String): Boolean
    fun deletePhoneVideo(contentUri: String, permanent: Boolean): Pair<Boolean, String>
}

class LocalCinemaServer(
    private val context: Context,
    private val db: CinemaDatabase,
    private val scanner: MediaScanner,
    private val thumbs: ThumbnailManager,
    private val host: NativeActionHost,
) {
    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private val workers: ExecutorService = Executors.newCachedThreadPool()
    @Volatile
    private var running = false
    private val rng = Random()

    var port: Int = 0
        private set

    fun start(): Int {
        if (running && port > 0) return port
        val ss = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        serverSocket = ss
        port = ss.localPort
        running = true
        acceptThread = Thread({
            while (running) {
                try {
                    val client = ss.accept()
                    client.soTimeout = 30_000
                    workers.execute { handleClient(client) }
                } catch (_: IOException) {
                    if (!running) break
                }
            }
        }, "VelvetCinemaHttpAccept").apply {
            isDaemon = true
            start()
        }
        return port
    }

    fun stop() {
        running = false
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
        workers.shutdownNow()
    }

    private fun readLine(input: InputStream): String? {
        val baos = ByteArrayOutputStream(128)
        var prev = -1
        while (true) {
            val b = input.read()
            if (b == -1) {
                return if (baos.size() == 0) null else baos.toString("UTF-8")
            }
            if (b == '\n'.code) {
                val bytes = baos.toByteArray()
                val len = if (bytes.isNotEmpty() && bytes[bytes.size - 1] == '\r'.code.toByte()) bytes.size - 1 else bytes.size
                return String(bytes, 0, len, Charsets.UTF_8)
            }
            baos.write(b)
            prev = b
        }
    }

    private fun handleClient(socket: Socket) {
        try {
            socket.use { s ->
                val input = BufferedInputStream(s.getInputStream(), 16 * 1024)
                val output = BufferedOutputStream(s.getOutputStream(), 64 * 1024)

                val requestLine = readLine(input) ?: return
                val parts = requestLine.split(" ")
                if (parts.size < 2) return
                val method = parts[0].uppercase(Locale.US)
                val rawTarget = parts[1]

                val headers = HashMap<String, String>()
                while (true) {
                    val line = readLine(input) ?: break
                    if (line.isEmpty()) break
                    val colon = line.indexOf(':')
                    if (colon > 0) {
                        val k = line.substring(0, colon).trim().lowercase(Locale.US)
                        val v = line.substring(colon + 1).trim()
                        headers[k] = v
                    }
                }

                val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
                val bodyBytes = if (contentLength > 0 && contentLength <= 2 * 1024 * 1024) {
                    val buf = ByteArray(contentLength)
                    var off = 0
                    while (off < contentLength) {
                        val r = input.read(buf, off, contentLength - off)
                        if (r <= 0) break
                        off += r
                    }
                    buf
                } else {
                    ByteArray(0)
                }

                val qIdx = rawTarget.indexOf('?')
                val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
                val queryStr = if (qIdx >= 0) rawTarget.substring(qIdx + 1) else ""
                val qs = parseQueryString(queryStr)

                route(method, path, qs, headers, bodyBytes, output)
                output.flush()
            }
        } catch (_: Exception) {
            // Client aborted or closed socket cleanly
        }
    }

    private fun parseQueryString(q: String): Map<String, String> {
        if (q.isEmpty()) return emptyMap()
        val map = LinkedHashMap<String, String>()
        for (pair in q.split("&")) {
            if (pair.isEmpty()) continue
            val eq = pair.indexOf('=')
            val k = try {
                URLDecoder.decode(if (eq >= 0) pair.substring(0, eq) else pair, "UTF-8")
            } catch (_: Exception) {
                continue
            }
            val v = try {
                if (eq >= 0) URLDecoder.decode(pair.substring(eq + 1), "UTF-8") else ""
            } catch (_: Exception) {
                ""
            }
            map[k] = v
        }
        return map
    }

    private fun parseJsonBody(bytes: ByteArray): JSONObject {
        if (bytes.isEmpty()) return JSONObject()
        return try {
            JSONObject(String(bytes, Charsets.UTF_8))
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun writeHeaders(
        out: OutputStream,
        status: Int,
        reason: String,
        contentType: String,
        contentLength: Long,
        extra: Map<String, String> = emptyMap(),
    ) {
        val sb = StringBuilder(256)
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n")
        sb.append("Content-Type: ").append(contentType).append("\r\n")
        sb.append("Content-Length: ").append(contentLength).append("\r\n")
        sb.append("Connection: close\r\n")
        for ((k, v) in extra) {
            sb.append(k).append(": ").append(v).append("\r\n")
        }
        sb.append("\r\n")
        out.write(sb.toString().toByteArray(Charsets.US_ASCII))
    }

    private fun sendJson(out: OutputStream, obj: JSONObject, status: Int = 200) {
        val bytes = obj.toString().toByteArray(Charsets.UTF_8)
        val reason = when (status) {
            200 -> "OK"
            400 -> "Bad Request"
            403 -> "Forbidden"
            404 -> "Not Found"
            else -> "Internal Server Error"
        }
        writeHeaders(
            out,
            status,
            reason,
            "application/json; charset=utf-8",
            bytes.size.toLong(),
            mapOf("Cache-Control" to "no-store"),
        )
        out.write(bytes)
    }

    private fun sendBytes(
        out: OutputStream,
        data: ByteArray,
        contentType: String,
        cacheControl: String = "no-cache",
        headOnly: Boolean = false,
    ) {
        writeHeaders(
            out,
            200,
            "OK",
            contentType,
            data.size.toLong(),
            mapOf("Cache-Control" to cacheControl),
        )
        if (!headOnly) out.write(data)
    }

    private fun sendNotFound(out: OutputStream) {
        val msg = "Not Found".toByteArray(Charsets.UTF_8)
        writeHeaders(out, 404, "Not Found", "text/plain; charset=utf-8", msg.size.toLong())
        out.write(msg)
    }

    private fun guessMime(path: String): String {
        val ext = path.substringAfterLast('.', "").lowercase(Locale.US)
        return when (ext) {
            "html", "htm" -> "text/html; charset=utf-8"
            "css" -> "text/css; charset=utf-8"
            "js" -> "application/javascript; charset=utf-8"
            "json" -> "application/json; charset=utf-8"
            "svg" -> "image/svg+xml; charset=utf-8"
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "webp" -> "image/webp"
            "mp4", "m4v" -> "video/mp4"
            "webm" -> "video/webm"
            "mkv" -> "video/x-matroska"
            "mov" -> "video/quicktime"
            "avi" -> "video/x-msvideo"
            "ts" -> "video/mp2t"
            "flv" -> "video/x-flv"
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
        }
    }

    private fun serveAsset(out: OutputStream, assetPath: String, headOnly: Boolean) {
        if (assetPath.contains("..")) return sendNotFound(out)
        try {
            val bytes = context.assets.open(assetPath).use { it.readBytes() }
            sendBytes(out, bytes, guessMime(assetPath), "no-store, no-cache, must-revalidate", headOnly)
        } catch (_: IOException) {
            sendNotFound(out)
        }
    }

    private fun serveThumb(out: OutputStream, videoId: Long, headOnly: Boolean) {
        val file = thumbs.ensureThumbnail(videoId, null)
        if (file != null && file.exists()) {
            val bytes = file.readBytes()
            sendBytes(out, bytes, "image/jpeg", "public, max-age=86400", headOnly)
            return
        }
        val svg = (
            "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 480 270\">" +
                "<rect width=\"480\" height=\"270\" fill=\"#181512\"/>" +
                "<circle cx=\"240\" cy=\"135\" r=\"34\" fill=\"none\" stroke=\"#d8b370\" stroke-opacity=\"0.4\" stroke-width=\"2\"/>" +
                "<polygon points=\"232,120 232,150 258,135\" fill=\"#d8b370\" fill-opacity=\"0.6\"/>" +
                "</svg>"
            ).toByteArray(Charsets.UTF_8)
        sendBytes(out, svg, "image/svg+xml; charset=utf-8", "no-cache", headOnly)
    }

    private fun streamVideo(
        out: OutputStream,
        videoId: Long,
        rangeHeader: String?,
        headOnly: Boolean,
    ) {
        val ref = db.getVideoMediaRef(videoId) ?: return sendNotFound(out)
        if (ref.contentUri.isEmpty()) return sendNotFound(out)

        val uri = Uri.parse(ref.contentUri)
        val afd = try {
            context.contentResolver.openAssetFileDescriptor(uri, "r")
        } catch (_: Exception) {
            null
        } ?: return sendNotFound(out)

        afd.use { descriptor ->
            val fileSize = if (descriptor.length >= 0L) {
                descriptor.length
            } else {
                descriptor.parcelFileDescriptor.statSize
            }
            if (fileSize <= 0L) return sendNotFound(out)

            val mime = context.contentResolver.getType(uri) ?: guessMime(ref.filename)
            var start = 0L
            var end = fileSize - 1L
            var isPartial = false

            if (!rangeHeader.isNullOrBlank() && rangeHeader.startsWith("bytes=")) {
                val spec = rangeHeader.substring(6).split(",")[0].trim()
                val rp = spec.split("-")
                try {
                    if (rp[0].isNotEmpty()) {
                        start = rp[0].toLong()
                        if (rp.size > 1 && rp[1].isNotEmpty()) {
                            end = rp[1].toLong()
                        }
                    } else if (rp.size > 1 && rp[1].isNotEmpty()) {
                        val suffix = rp[1].toLong()
                        start = max(0L, fileSize - suffix)
                        end = fileSize - 1L
                    }
                    isPartial = true
                } catch (_: Exception) {
                    start = 0L
                    end = fileSize - 1L
                    isPartial = false
                }
            }

            if (start >= fileSize) {
                writeHeaders(
                    out,
                    416,
                    "Range Not Satisfiable",
                    "text/plain",
                    0L,
                    mapOf("Content-Range" to "bytes */$fileSize"),
                )
                return
            }
            end = min(end, fileSize - 1L)
            val contentLen = end - start + 1L

            val extra = LinkedHashMap<String, String>()
            extra["Accept-Ranges"] = "bytes"
            extra["Cache-Control"] = "private, max-age=3600"
            if (isPartial) {
                extra["Content-Range"] = "bytes $start-$end/$fileSize"
            }

            writeHeaders(
                out,
                if (isPartial) 206 else 200,
                if (isPartial) "Partial Content" else "OK",
                mime,
                contentLen,
                extra,
            )
            if (headOnly) return

            FileInputStream(descriptor.fileDescriptor).use { fis ->
                val baseOffset = descriptor.startOffset
                fis.channel.position(baseOffset + start)
                val buf = ByteArray(256 * 1024)
                var remaining = contentLen
                while (remaining > 0L) {
                    val toRead = min(buf.size.toLong(), remaining).toInt()
                    val r = fis.read(buf, 0, toRead)
                    if (r <= 0) break
                    out.write(buf, 0, r)
                    remaining -= r
                }
            }
        }
    }

    private fun route(
        method: String,
        path: String,
        qs: Map<String, String>,
        headers: Map<String, String>,
        bodyBytes: ByteArray,
        out: OutputStream,
    ) {
        val isGet = method == "GET" || method == "HEAD"
        val headOnly = method == "HEAD"

        if (isGet) {
            if (path == "/" || path == "/index.html") {
                return serveAsset(out, "static/index.html", headOnly)
            }
            if (path.startsWith("/static/")) {
                val rel = path.removePrefix("/static/")
                return serveAsset(out, "static/$rel", headOnly)
            }
            if (path == "/api/ping") {
                return sendJson(out, JSONObject().put("ok", true).put("platform", "android"))
            }
            if (path == "/api/stats") {
                return sendJson(out, db.getStats(scanner.lastScanInfo, thumbs.getPrewarmState()))
            }
            if (path == "/api/collections") {
                return sendJson(out, db.getCollections(qs["sort"] ?: "code"))
            }
            if (path == "/api/videos") {
                return sendJson(out, db.listVideos(qs))
            }
            if (path == "/api/tags") {
                return sendJson(out, db.listTags())
            }
            if (path == "/api/config") {
                return sendJson(out, JSONObject().put("media_root", "Android MediaStore").put("platform", "android"))
            }
            if (path == "/api/lan/status") {
                return sendJson(out, JSONObject().put("enabled", false).put("platform", "android"))
            }
            if (path == "/api/prewarm") {
                return sendJson(out, thumbs.getPrewarmState())
            }
            if (path == "/api/android/folders") {
                return sendJson(out, scanner.getAllDiscoveredFolders())
            }

            Regex("^/api/videos/(\\d+)$").matchEntire(path)?.let { m ->
                val detail = db.getVideoDetail(m.groupValues[1].toLong())
                    ?: return sendJson(out, JSONObject().put("error", "影片不存在"), 404)
                return sendJson(out, detail)
            }

            Regex("^/api/thumb/(\\d+)$").matchEntire(path)?.let { m ->
                return serveThumb(out, m.groupValues[1].toLong(), headOnly)
            }

            Regex("^/api/stream/(\\d+)$").matchEntire(path)?.let { m ->
                return streamVideo(out, m.groupValues[1].toLong(), headers["range"], headOnly)
            }

            return sendNotFound(out)
        }

        if (method == "POST") {
            val body = parseJsonBody(bodyBytes)
            if (path == "/api/scan") {
                return sendJson(out, scanner.scanLibrary())
            }
            if (path == "/api/config") {
                return sendJson(out, JSONObject().put("ok", true).put("config", JSONObject().put("media_root", "Android MediaStore")))
            }
            if (path == "/api/android/folders") {
                val arr = body.optJSONArray("excluded_folders") ?: JSONArray()
                val excluded = ArrayList<String>()
                for (i in 0 until arr.length()) excluded.add(arr.optString(i, ""))
                db.setExcludedFolders(excluded)
                return sendJson(out, JSONObject().put("ok", true))
            }
            if (path == "/api/blindbox") {
                val res = db.pickBlindbox(body) { vidId -> thumbs.ensureThumbnail(vidId, null) }
                return sendJson(out, res)
            }
            if (path == "/api/feed") {
                return sendJson(out, db.pickFeed(body))
            }
            if (path == "/api/tags") {
                val res = db.createTag(body.optString("name", ""), body.optString("color", "#d8b370"))
                return sendJson(out, res, if (res.has("error")) 400 else 200)
            }
            if (path == "/api/prewarm/start") {
                return sendJson(out, thumbs.startPrewarm(body.optString("collection", "")))
            }
            if (path == "/api/prewarm/stop") {
                return sendJson(out, thumbs.stopPrewarm())
            }
            if (path == "/api/lan/toggle") {
                return sendJson(out, JSONObject().put("ok", false).put("error", "手机版直接读取本机视频，无需开启局域网模式"))
            }

            Regex("^/api/videos/(\\d+)/watch$").matchEntire(path)?.let { m ->
                return sendJson(out, db.recordWatch(m.groupValues[1].toLong()))
            }

            Regex("^/api/videos/(\\d+)/bookmarks$").matchEntire(path)?.let { m ->
                val vid = m.groupValues[1].toLong()
                return sendJson(out, db.addBookmark(vid, body.optDouble("time_sec", 0.0), body.optString("label", "")))
            }

            Regex("^/api/videos/(\\d+)/thumb$").matchEntire(path)?.let { m ->
                val vid = m.groupValues[1].toLong()
                val ref = db.getVideoMediaRef(vid)
                    ?: return sendJson(out, JSONObject().put("error", "影片不存在"), 404)
                val mode = body.optString("mode", "timestamp")
                val ts = if (mode == "random") {
                    if (ref.duration > 3.0) {
                        ref.duration * (0.08 + rng.nextDouble() * 0.80)
                    } else {
                        rng.nextDouble() * max(0.2, ref.duration * 0.8)
                    }
                } else {
                    max(0.0, body.optDouble("time_sec", 0.0))
                }
                val file = thumbs.ensureThumbnail(vid, forceTsSec = ts)
                    ?: return sendJson(out, JSONObject().put("ok", false).put("error", "截取封面失败"), 500)
                val detail = db.getVideoDetail(vid)
                return sendJson(
                    out,
                    JSONObject()
                        .put("ok", true)
                        .put("video", detail)
                        .put("thumb_version", detail?.optInt("thumb_version", 1) ?: 1)
                        .put("size", file.length())
                )
            }

            Regex("^/api/videos/(\\d+)/open-external$").matchEntire(path)?.let { m ->
                val vid = m.groupValues[1].toLong()
                val ref = db.getVideoMediaRef(vid)
                    ?: return sendJson(out, JSONObject().put("ok", false).put("error", "本地文件不存在"), 404)
                val mime = context.contentResolver.getType(Uri.parse(ref.contentUri)) ?: guessMime(ref.filename)
                val ok = host.openExternalVideo(ref.contentUri, mime)
                if (!ok) {
                    return sendJson(out, JSONObject().put("ok", false).put("error", "未找到可用的外部视频播放器"), 500)
                }
                if (body.optBoolean("record_watch", true)) {
                    return sendJson(out, db.recordWatch(vid))
                }
                return sendJson(out, JSONObject().put("ok", true))
            }

            Regex("^/api/videos/(\\d+)/reveal$").matchEntire(path)?.let { m ->
                val vid = m.groupValues[1].toLong()
                val ref = db.getVideoMediaRef(vid)
                    ?: return sendJson(out, JSONObject().put("ok", false).put("error", "影片不存在"), 404)
                return sendJson(
                    out,
                    JSONObject()
                        .put("ok", true)
                        .put("abs_path", ref.absPath)
                        .put("folder_path", File(ref.absPath).parent ?: "")
                )
            }

            return sendJson(out, JSONObject().put("error", "Unknown endpoint"), 404)
        }

        if (method == "PATCH") {
            val body = parseJsonBody(bodyBytes)
            Regex("^/api/videos/(\\d+)$").matchEntire(path)?.let { m ->
                val res = db.patchVideo(m.groupValues[1].toLong(), body)
                    ?: return sendJson(out, JSONObject().put("error", "影片不存在"), 404)
                return sendJson(out, res)
            }
            return sendJson(out, JSONObject().put("error", "Unknown endpoint"), 404)
        }

        if (method == "DELETE") {
            Regex("^/api/bookmarks/(\\d+)$").matchEntire(path)?.let { m ->
                return sendJson(out, db.deleteBookmark(m.groupValues[1].toLong()))
            }
            Regex("^/api/tags/(\\d+)$").matchEntire(path)?.let { m ->
                return sendJson(out, db.deleteTag(m.groupValues[1].toLong()))
            }
            Regex("^/api/videos/(\\d+)$").matchEntire(path)?.let { m ->
                val vid = m.groupValues[1].toLong()
                val ref = db.getVideoMediaRef(vid)
                    ?: return sendJson(out, JSONObject().put("ok", false).put("error", "影片不存在"), 404)
                val permanent = qs["permanent"] in setOf("1", "true", "yes")
                val (ok, msg) = host.deletePhoneVideo(ref.contentUri, permanent)
                if (!ok) {
                    return sendJson(out, JSONObject().put("ok", false).put("error", msg), 400)
                }
                db.deleteVideoRecord(vid)
                return sendJson(out, JSONObject().put("ok", true))
            }
            return sendJson(out, JSONObject().put("error", "Unknown endpoint"), 404)
        }

        sendJson(out, JSONObject().put("error", "Method not allowed"), 405)
    }
}
