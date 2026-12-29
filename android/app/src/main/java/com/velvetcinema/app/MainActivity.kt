package com.velvetcinema.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class MainActivity : Activity(), NativeActionHost {

    companion object {
        private const val REQ_MEDIA_PERM = 1001
        private const val REQ_DELETE_MEDIA = 1002
    }

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var db: CinemaDatabase
    private lateinit var scanner: MediaScanner
    private lateinit var thumbs: ThumbnailManager
    private lateinit var server: LocalCinemaServer

    private var customFullscreenView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var lastBackPressedAt = 0L

    private var pendingDeleteLatch: CountDownLatch? = null
    @Volatile
    private var pendingDeleteApproved = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.statusBarColor = Color.parseColor("#0B0A09")
        window.navigationBarColor = Color.parseColor("#0B0A09")

        db = CinemaDatabase(applicationContext)
        scanner = MediaScanner(applicationContext, db)
        thumbs = ThumbnailManager(applicationContext, db)
        server = LocalCinemaServer(applicationContext, db, scanner, thumbs, this)
        val port = server.start()

        // Run initial MediaStore scan asynchronously if permission already granted
        if (hasMediaPermissionInternal()) {
            Thread { scanner.scanLibrary() }.start()
        }

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0B0A09"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0B0A09"))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                allowFileAccess = false
                cacheMode = WebSettings.LOAD_NO_CACHE
                useWideViewPort = true
                loadWithOverviewMode = true
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
            }
            clearCache(true)
            addJavascriptInterface(AndroidJsBridge(), "VelvetAndroid")
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    // Prompt for media permission on very first launch if not granted
                    if (!hasMediaPermissionInternal()) {
                        requestMediaPermissionInternal()
                    }
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                    if (view == null) return
                    customFullscreenView?.let { rootContainer.removeView(it) }
                    customFullscreenView = view
                    customViewCallback = callback
                    rootContainer.addView(
                        view,
                        FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                        ),
                    )
                    applyImmersive(true)
                }

                override fun onHideCustomView() {
                    customFullscreenView?.let { rootContainer.removeView(it) }
                    customFullscreenView = null
                    customViewCallback?.onCustomViewHidden()
                    customViewCallback = null
                }
            }
        }

        rootContainer.addView(webView)
        setContentView(rootContainer)
        webView.loadUrl("http://127.0.0.1:$port/")
    }

    override fun onDestroy() {
        try {
            webView.destroy()
        } catch (_: Exception) {
        }
        server.stop()
        db.close()
        super.onDestroy()
    }

    private fun requiredMediaPermission(): String {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Manifest.permission.READ_MEDIA_VIDEO
        } else {
            Manifest.permission.READ_EXTERNAL_STORAGE
        }
    }

    private fun hasMediaPermissionInternal(): Boolean {
        return checkSelfPermission(requiredMediaPermission()) == PackageManager.PERMISSION_GRANTED
    }

    private fun requestMediaPermissionInternal() {
        val perm = requiredMediaPermission()
        if (checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED) {
            notifyJsPermission(true)
            return
        }
        requestPermissions(arrayOf(perm), REQ_MEDIA_PERM)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_MEDIA_PERM) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            if (granted) {
                Thread {
                    scanner.scanLibrary()
                    runOnUiThread { notifyJsPermission(true) }
                }.start()
            } else {
                notifyJsPermission(false)
            }
        }
    }

    private fun notifyJsPermission(granted: Boolean) {
        webView.evaluateJavascript(
            "window.VelvetMobile && window.VelvetMobile.onAndroidPermissionResult && window.VelvetMobile.onAndroidPermissionResult($granted);",
            null,
        )
    }

    @Suppress("DEPRECATION")
    private fun applyImmersive(enabled: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val ctrl = window.insetsController ?: return
            if (enabled) {
                ctrl.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                ctrl.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            } else {
                ctrl.show(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
            }
        } else {
            window.decorView.systemUiVisibility = if (enabled) {
                (View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    or View.SYSTEM_UI_FLAG_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION)
            } else {
                View.SYSTEM_UI_FLAG_VISIBLE
            }
        }
    }

    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (customFullscreenView != null) {
            customViewCallback?.onCustomViewHidden()
            return
        }
        webView.evaluateJavascript(
            "(function(){ return !!(window.VelvetMobile && window.VelvetMobile.handleBackPress && window.VelvetMobile.handleBackPress()); })()"
        ) { res ->
            if (res == "true") return@evaluateJavascript
            val now = System.currentTimeMillis()
            if (now - lastBackPressedAt < 1800L) {
                finish()
            } else {
                lastBackPressedAt = now
                Toast.makeText(this, "再按一次返回退出 Velvet Cinema", Toast.LENGTH_SHORT).show()
            }
        }
    }

    override fun openExternalVideo(contentUri: String, mimeType: String): Boolean {
        return try {
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(Uri.parse(contentUri), mimeType.ifEmpty { "video/*" })
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            runOnUiThread {
                try {
                    startActivity(Intent.createChooser(intent, "选择外部播放器"))
                } catch (_: Exception) {
                }
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    override fun deletePhoneVideo(contentUri: String, permanent: Boolean): Pair<Boolean, String> {
        val uri = Uri.parse(contentUri)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val latch = CountDownLatch(1)
            pendingDeleteApproved = false
            pendingDeleteLatch = latch
            runOnUiThread {
                try {
                    val pi = if (permanent) {
                        MediaStore.createDeleteRequest(contentResolver, listOf(uri))
                    } else {
                        MediaStore.createTrashRequest(contentResolver, listOf(uri), true)
                    }
                    startIntentSenderForResult(pi.intentSender, REQ_DELETE_MEDIA, null, 0, 0, 0)
                } catch (_: Exception) {
                    latch.countDown()
                }
            }
            latch.await(60, TimeUnit.SECONDS)
            pendingDeleteLatch = null
            return if (pendingDeleteApproved) {
                true to "OK"
            } else {
                false to "已取消删除操作"
            }
        } else {
            return try {
                val rows = contentResolver.delete(uri, null, null)
                if (rows > 0) true to "OK" else false to "无法删除该文件，请检查存储权限"
            } catch (e: Exception) {
                false to (e.message ?: "删除失败")
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_DELETE_MEDIA) {
            pendingDeleteApproved = (resultCode == RESULT_OK)
            pendingDeleteLatch?.countDown()
        }
    }

    inner class AndroidJsBridge {
        @JavascriptInterface
        fun hasMediaPermission(): Boolean = hasMediaPermissionInternal()

        @JavascriptInterface
        fun requestMediaPermission() {
            runOnUiThread {
                val perm = requiredMediaPermission()
                if (!hasMediaPermissionInternal() && !shouldShowRequestPermissionRationale(perm)) {
                    // Try system permission dialog first; if user permanently denied, settings can still be opened
                    requestMediaPermissionInternal()
                } else {
                    requestMediaPermissionInternal()
                }
            }
        }

        @JavascriptInterface
        fun openAppSettings() {
            runOnUiThread {
                try {
                    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                        data = Uri.fromParts("package", packageName, null)
                    }
                    startActivity(intent)
                } catch (_: Exception) {
                }
            }
        }

        @JavascriptInterface
        fun setOrientation(mode: String) {
            runOnUiThread {
                requestedOrientation = when (mode.lowercase()) {
                    "portrait" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
                    "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    else -> ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR
                }
            }
        }

        @JavascriptInterface
        fun setImmersive(enabled: Boolean) {
            runOnUiThread { applyImmersive(enabled) }
        }
    }
}
