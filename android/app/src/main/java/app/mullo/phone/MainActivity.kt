package app.mullo.phone

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.view.WindowInsets
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.URLUtil
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewFeature
import org.json.JSONObject

class MainActivity : Activity() {

    companion object {
        @Volatile var onWatchRecording: (() -> Boolean)? = null
        @Volatile var askServer: ((String?, String?) -> Unit)? = null
        @Volatile var finishServer: ((Boolean) -> Unit)? = null
        @Volatile var onReminderTap: (() -> Unit)? = null
        @Volatile var openPage: ((Intent) -> Unit)? = null
        @Volatile var afterExport: (() -> Unit)? = null
        @Volatile var inFront = false
        private const val REQ_MIC = 1
        private const val REQ_FILE = 2
        private const val REQ_NOTIFY = 3
    }

    private lateinit var web: WebView
    private lateinit var playStore: PlayStore
    private var pendingMic: PermissionRequest? = null
    private var pendingFiles: ValueCallback<Array<Uri>>? = null

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        WebView.setWebContentsDebuggingEnabled(debuggable)

        Handover.clearOldIfDue(this)
        val files = WebFiles(this)
        val watchAudio = WatchAudio(this)
        val loader = WebViewAssetLoader.Builder()
            .setDomain(APP_HOST)
            .addPathHandler("/watch-inbox/", watchAudio)
            .addPathHandler("/", files)
            .build()
        fun intercept(url: Uri): WebResourceResponse? = when (url.host) {
            APP_HOST -> loader.shouldInterceptRequest(url)
            LIVE_HOST -> {
                val path = url.path ?: ""
                when {
                    path == "/app/config.json" -> files.liveConfig()
                    path.startsWith("/app/watch-inbox/") -> watchAudio.handle(path.removePrefix("/app/watch-inbox/"))
                    path.startsWith("/watch-inbox/") -> watchAudio.handle(path.removePrefix("/watch-inbox/"))
                    path.startsWith("/handover/") -> Handover.serve(this, path.removePrefix("/handover/"))
                    else -> null
                }
            }
            else -> null
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) {
            ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(object : ServiceWorkerClientCompat() {
                override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? = intercept(request.url)
            })
        }

        web = WebView(this)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
        }
        web.isVerticalScrollBarEnabled = false
        web.isHorizontalScrollBarEnabled = false
        web.addJavascriptInterface(MulloWatchJs(applicationContext), "MulloWatch")
        web.addJavascriptInterface(MulloNativeJs(applicationContext), "MulloNative")
        web.addJavascriptInterface(MulloGoogleJs(this), "MulloGoogle")
        playStore = PlayStore(this)
        web.addJavascriptInterface(MulloPlayJs(this, playStore), "MulloPlay")
        web.addJavascriptInterface(MulloOnPhoneJs(applicationContext), "MulloOnPhone")
        web.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ -> download(url, userAgent, contentDisposition, mimeType) }
        web.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                pageReady = false
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (isMullo(Uri.parse(url))) pageReady = true
            }

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = intercept(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (isMullo(request.url)) return false
                openOutside(request.url)
                return true
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame && request.url.host == LIVE_HOST) needInternetOnce()
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                val mic = PermissionRequest.RESOURCE_AUDIO_CAPTURE
                val o = request.origin
                val ours = o.scheme == "https" && (o.host == LIVE_HOST || (o.host == APP_HOST && isMullo(o)))
                if (!ours || mic !in request.resources) {
                    request.deny()
                    return
                }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(arrayOf(mic))
                } else {
                    pendingMic = request
                    requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
                }
            }

            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                pendingFiles?.onReceiveValue(null)
                pendingFiles = callback
                return try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(params.createIntent(), REQ_FILE)
                    true
                } catch (_: ActivityNotFoundException) {
                    pendingFiles = null
                    false
                }
            }
        }

        val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val frame = FrameLayout(this).apply { setBackgroundColor(Color.parseColor(if (night) "#000000" else "#f5f7f9")) }
        frame.addView(web, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        frame.setOnApplyWindowInsetsListener { v, insets ->
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsets.CONSUMED
        }
        setContentView(frame)

        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIFY)
            }
        }

        handleBridgeIntent(intent)
        val task = taskToOpen(intent)
        val note = noteToOpen(intent)
        afterExport = { runOnUiThread { web.loadUrl(LIVE_START) } }
        val hash = note?.let { "#/rec/$it" } ?: task?.let { "#/actions/$it" } ?: if (Morning.opens(intent)) Morning.HASH else if (Evening.opens(intent)) Evening.HASH else if (Afternoon.opens(intent)) Afternoon.HASH else ""
        if (savedInstanceState == null || hash.isNotEmpty()) web.loadUrl(startUrl(hash))
        else web.restoreState(savedInstanceState)
        Push.refresh(this)
    }

    private fun startUrl(hash: String): String = when {
        BuildConfig.LOCAL_WEB -> "$APP_ORIGIN/$hash"
        Handover.home(this) == Handover.BUNDLED -> "$APP_ORIGIN/#/handover"
        else -> "$LIVE_START$hash"
    }

    private fun isMullo(url: Uri): Boolean = when (url.host) {
        LIVE_HOST -> url.path.let { it == "/app" || it?.startsWith("/app/") == true }
        APP_HOST -> BuildConfig.LOCAL_WEB || Handover.home(this) == Handover.BUNDLED
        else -> false
    }

    private fun download(url: String, userAgent: String?, contentDisposition: String?, mimeType: String?) {
        val uri = Uri.parse(url)
        when (uri.scheme) {
            "blob", "data" -> web.evaluateJavascript(
                "(window.mulloSaveAudio && window.mulloSaveAudio(${JSONObject.quote(url)})) ? '1' : '0'",
            ) { answer ->
                if (answer != "\"1\"") Downloads.cancel(this, "")
            }
            "https" -> try {
                val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
                val request = DownloadManager.Request(uri)
                    .setMimeType(mimeType)
                    .addRequestHeader("User-Agent", userAgent ?: "")
                    .setTitle(name)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
                CookieManager.getInstance().getCookie(url)?.let { request.addRequestHeader("Cookie", it) }
                (getSystemService(DOWNLOAD_SERVICE) as DownloadManager).enqueue(request)
                Toast.makeText(this, "Downloading $name", Toast.LENGTH_SHORT).show()
            } catch (_: Exception) {
                Downloads.cancel(this, "")
            }
            else -> Downloads.cancel(this, "")
        }
    }

    private var offlineShown = false
    private fun needInternetOnce() {
        if (offlineShown) return
        offlineShown = true
        AlertDialog.Builder(this)
            .setTitle("Mullo needs the internet once")
            .setMessage("To finish its update, Mullo has to go online one time. Your recordings are safe, and the watch keeps recording meanwhile.")
            .setCancelable(false)
            .setPositiveButton("Try again") { _, _ -> offlineShown = false; web.reload() }
            .show()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleBridgeIntent(intent)
        taskToOpen(intent)?.let { openHash("#/actions/$it") }
        noteToOpen(intent)?.let { openHash("#/rec/$it") }
        if (Morning.opens(intent)) openHash(Morning.HASH, again = true)
        if (Evening.opens(intent)) openHash(Evening.HASH, again = true)
        if (Afternoon.opens(intent)) openHash(Afternoon.HASH, again = true)
    }

    private fun noteToOpen(intent: Intent?): String? =
        if (intent?.action == Push.ACTION_OPEN_NOTE) intent.getStringExtra(Push.EXTRA_NOTE)?.takeIf(Push::validId) else null

    private var pageReady = false

    private fun openHash(hash: String, again: Boolean = false) {
        if (!pageReady) { web.loadUrl(startUrl(hash)); return }
        val h = JSONObject.quote(hash)
        val same = if (again) "if (location.hash === $h) { scrollTo(0, 0); dispatchEvent(new HashChangeEvent('hashchange')) } else " else ""
        web.evaluateJavascript("${same}location.hash = $h", null)
    }

    private fun taskToOpen(intent: Intent?): String? =
        if (intent?.action == Reminders.ACTION_OPEN_TASK) intent.getStringExtra(Reminders.EXTRA_ID)?.takeIf(Reminders::validId)?.let(Reminders::taskOf) else null

    override fun onResume() {
        super.onResume()
        onWatchRecording = {
            runOnUiThread { web.evaluateJavascript("dispatchEvent(new Event('mullo-watch'))", null) }
            true
        }
        askServer = { url, key -> runOnUiThread { confirmServer(url, key) } }
        onReminderTap = { runOnUiThread { web.evaluateJavascript("dispatchEvent(new Event('mullo-reminder'))", null) } }
        inFront = true
        Push.onToken = { runOnUiThread { web.evaluateJavascript("dispatchEvent(new Event('mullo-push'))", null) } }
        openPage = { page -> runOnUiThread { try { startActivity(page) } catch (_: ActivityNotFoundException) { } } }
        finishServer = { ok ->
            runOnUiThread {
                val p = pendingServer
                pendingServer = null
                if (ok && p != null) { Cloud.setServer(this, p.first, p.second); web.reload() }
            }
        }
    }

    private var pendingServer: Pair<String, String>? = null

    private fun confirmServer(url: String?, key: String?) {
        val toOwn = url != null && key != null
        AlertDialog.Builder(this)
            .setTitle(if (toOwn) "Use your own server?" else "Back to Mullo's server?")
            .setMessage(
                if (toOwn) "${Uri.parse(url).host}\n\nOn Mullo's server, every connected app (Claude, ChatGPT...) and API key is disconnected, and you're signed out on your other devices. This phone stays signed in to Mullo for the AI only: your plan, a Mullo Pro key or your own AI key keep working through it. Then sign in on your server: it's a new account there. The notes on this phone stay and are copied there once you sign in."
                else "You'll be signed out of your own server here. Your Mullo sign-in for the AI carries on as your Mullo account (or sign in again). The notes on this phone stay.",
            )
            .setPositiveButton(if (toOwn) "Use it" else "Use Mullo's server") { _, _ ->
                when {
                    toOwn && !Cloud.isOwn(this) -> {
                        pendingServer = url!! to key!!
                        web.evaluateJavascript("dispatchEvent(new Event('mullo-leave-server'))", null)
                    }
                    toOwn -> { Cloud.setServer(this, url!!, key!!); web.reload() }
                    else -> { Cloud.useMullo(this); web.reload() }
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    fun sendGoogleResult(json: String) {
        web.evaluateJavascript("dispatchEvent(new CustomEvent('mullo-google', { detail: ${JSONObject.quote(json)} }))", null)
    }

    fun sendStoreResult(id: String?, answer: JSONObject?) {
        val msg = JSONObject().put("id", id ?: JSONObject.NULL).put("answer", answer ?: JSONObject.NULL).toString()
        runOnUiThread { web.evaluateJavascript("dispatchEvent(new CustomEvent('mullo-store', { detail: ${JSONObject.quote(msg)} }))", null) }
    }

    override fun onPause() {
        onWatchRecording = null
        askServer = null
        finishServer = null
        onReminderTap = null
        openPage = null
        inFront = false
        Push.onToken = null
        super.onPause()
    }

    override fun onDestroy() {
        afterExport = null
        MicService.stop(this)
        playStore.end()
        super.onDestroy()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    @SuppressLint("GestureBackNavigation")
    @Deprecated("Android 12 and older")
    override fun onBackPressed() = goBack()

    private fun goBack() {
        if (web.canGoBack()) { web.goBack(); return }
        web.evaluateJavascript("(window.mulloBackAtRoot && window.mulloBackAtRoot()) ? '1' : '0'") { answer ->
            if (answer != "\"1\"") finish()
        }
    }

    private fun handleBridgeIntent(intent: Intent?) {
        intent ?: return
        if (!BuildConfig.LOCAL_WEB) return
        if (intent.action != Intent.ACTION_SEND) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
        val link = Regex("https://[^\\s]+").find(text)?.value ?: return
        val host = Uri.parse(link).host ?: return
        AlertDialog.Builder(this)
            .setTitle("Use as Mullo's AI bridge?")
            .setMessage("$host\n\nRecordings you transcribe will be sent there. Only use your own bridge.")
            .setPositiveButton("Use it") { _, _ -> if (Bridge.set(this, link) != null) web.reload() }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun openOutside(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_MIC) return
        val req = pendingMic ?: return
        pendingMic = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        } else {
            req.deny()
        }
    }

    @Deprecated("Activity result API needs androidx.activity; a plain Activity keeps the dependency list short")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_FILE) return
        pendingFiles?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
        pendingFiles = null
    }
}
