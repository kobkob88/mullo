package app.mullo.phone

import android.content.Context
import android.net.Uri
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.FileInputStream

const val APP_HOST = "app.mullo.lizai.io"
const val APP_ORIGIN = "https://$APP_HOST"

const val LIVE_HOST = "mullo.lizai.io"
const val LIVE_START = "https://$LIVE_HOST/app/"

class WebFiles(private val ctx: Context) : WebViewAssetLoader.PathHandler {

    private val baseHeaders: Map<String, String> by lazy { parseHeaders() }

    override fun handle(path: String): WebResourceResponse? {
        val rel = path.ifEmpty { "index.html" }
        if (rel.contains("..")) return null
        if (rel == "config.json") return json(configJson())
        val stream = try {
            ctx.assets.open("web/$rel")
        } catch (_: Exception) {
            return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }
        return WebResourceResponse(mimeOf(rel), if (isText(rel)) "utf-8" else null, 200, "OK", headers(), stream)
    }

    fun liveConfig(): WebResourceResponse = WebResourceResponse(
        "application/json", "utf-8", 200, "OK", mapOf("Cache-Control" to "no-store"),
        ByteArrayInputStream(configJson().toByteArray()),
    )

    private fun configJson(): String {
        val pro = Bridge.proKey(ctx)
        val url = Bridge.appUrl(ctx)
        return JSONObject()
            .put("backend", "local")
            .put("supabaseUrl", Cloud.url(ctx))
            .put("supabaseAnonKey", Cloud.key(ctx))
            .put("ownServer", Cloud.isOwn(ctx))
            .put("bridgeUrl", url)
            .put("aiPlan", when {
                pro != null -> "pro"
                url == Bridge.PRO_URL -> "account"
                else -> JSONObject.NULL
            })
            .put("aiKey", pro ?: JSONObject.NULL)
            .put("aiOwnKey", Bridge.ownKey(ctx) ?: JSONObject.NULL)
            .put("aiOwnSttKey", Bridge.ownSttKey(ctx) ?: JSONObject.NULL)
            .put("mulloSupabaseUrl", if (Cloud.isOwn(ctx)) Cloud.URL else JSONObject.NULL)
            .put("mulloSupabaseAnonKey", if (Cloud.isOwn(ctx)) Cloud.PUBLISHABLE_KEY else JSONObject.NULL)
            .toString()
    }

    private fun json(body: String) = WebResourceResponse(
        "application/json", "utf-8", 200, "OK", headers() + ("Cache-Control" to "no-store"),
        ByteArrayInputStream(body.toByteArray()),
    )

    private fun headers(): Map<String, String> {
        val out = baseHeaders.toMutableMap()
        out["Content-Security-Policy"]?.let { csp ->
            val bridge = Uri.parse(Bridge.appUrl(ctx)).let { u -> "${u.scheme}://${u.authority}" }
            val mulloAccount = if (Cloud.isOwn(ctx)) Cloud.URL else ""
            out["Content-Security-Policy"] = csp.replace(Regex("connect-src [^;]*"), "connect-src 'self' ${Cloud.url(ctx)} $mulloAccount $bridge".replace(Regex(" +"), " ").trim())
        }
        return out
    }

    private fun parseHeaders(): Map<String, String> {
        val text = try { ctx.assets.open("web/_headers").bufferedReader().readText() } catch (_: Exception) { return emptyMap() }
        val out = linkedMapOf<String, String>()
        var inAll = false
        for (line in text.lines()) {
            if (line.isBlank() || line.trimStart().startsWith("#")) continue
            if (!line.startsWith(" ") && !line.startsWith("\t")) { inAll = line.trim() == "/*"; continue }
            if (!inAll) continue
            val i = line.indexOf(':')
            if (i > 0) out[line.substring(0, i).trim()] = line.substring(i + 1).trim()
        }
        return out
    }

    private fun isText(p: String) = Regex("\\.(html|css|js|json|txt|svg|webmanifest)$").containsMatchIn(p)

    private fun mimeOf(p: String) = when (p.substringAfterLast('.', "").lowercase()) {
        "html" -> "text/html"
        "css" -> "text/css"
        "js" -> "text/javascript"
        "json" -> "application/json"
        "txt" -> "text/plain"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "webmanifest" -> "application/manifest+json"
        else -> "application/octet-stream"
    }
}

object Cloud {
    const val URL = "https://YOUR-PROJECT.supabase.co"
    const val PUBLISHABLE_KEY = "sb_publishable_YOUR-KEY"

    private const val PREFS = "mullo"
    private const val SESSION = "account_session_sealed"
    private const val MULLO_SESSION = "mullo_session_sealed"
    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun save(ctx: Context, slot: String, json: String) {
        if (json.length > 16_000) return
        prefs(ctx).edit().putString(slot, SecretBox.seal(json)).apply()
    }
    private fun load(ctx: Context, slot: String): String = prefs(ctx).getString(slot, null)?.let(SecretBox::open) ?: ""

    fun saveSession(ctx: Context, json: String) = save(ctx, SESSION, json)
    fun loadSession(ctx: Context): String = load(ctx, SESSION)
    fun clearSession(ctx: Context) = prefs(ctx).edit().remove(SESSION).apply()

    fun saveMulloSession(ctx: Context, json: String) = save(ctx, MULLO_SESSION, json)
    fun loadMulloSession(ctx: Context): String = load(ctx, MULLO_SESSION)
    fun clearMulloSession(ctx: Context) = prefs(ctx).edit().remove(MULLO_SESSION).apply()

    private fun mulloSlot(ctx: Context) = if (isOwn(ctx)) MULLO_SESSION else SESSION
    fun hasMulloSession(ctx: Context) = load(ctx, mulloSlot(ctx)).isNotBlank()

    @Synchronized
    fun accessToken(ctx: Context, minSeconds: Long = 60): String? {
        val slot = mulloSlot(ctx)
        val session = runCatching { JSONObject(load(ctx, slot)) }.getOrNull() ?: return null
        val now = System.currentTimeMillis() / 1000
        if (session.optLong("expires_at") - minSeconds > now) return session.optString("access_token").ifBlank { null }
        val refresh = session.optString("refresh_token").ifBlank { return null }
        val conn = java.net.URL("$URL/auth/v1/token?grant_type=refresh_token").openConnection() as java.net.HttpURLConnection
        return try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 20_000
            conn.readTimeout = 20_000
            conn.doOutput = true
            conn.setRequestProperty("apikey", PUBLISHABLE_KEY)
            conn.setRequestProperty("Content-Type", "application/json")
            conn.outputStream.use { it.write(JSONObject().put("refresh_token", refresh).toString().toByteArray()) }
            if (conn.responseCode !in 200..299) return null
            val body = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            val user = body.optJSONObject("user")
            if (body.optString("access_token").isBlank() || body.optString("refresh_token").isBlank()
                || user?.optString("id") != session.optJSONObject("user")?.optString("id")) return null
            val expiresAt = body.optLong("expires_at").takeIf { it > 0 } ?: (now + body.optLong("expires_in", 3600))
            val next = JSONObject()
                .put("access_token", body.getString("access_token"))
                .put("refresh_token", body.getString("refresh_token"))
                .put("expires_at", expiresAt)
                .put("user", session.optJSONObject("user"))
            save(ctx, slot, next.toString())
            next.getString("access_token")
        } catch (_: Exception) {
            null
        } finally {
            conn.disconnect()
        }
    }

    private const val SERVER_URL = "server_url"
    private const val SERVER_KEY = "server_key"

    fun url(ctx: Context): String = prefs(ctx).getString(SERVER_URL, null) ?: URL
    fun key(ctx: Context): String = prefs(ctx).getString(SERVER_KEY, null) ?: PUBLISHABLE_KEY
    fun isOwn(ctx: Context) = prefs(ctx).contains(SERVER_URL)

    fun check(rawUrl: String, rawKey: String): Pair<Pair<String, String>?, String?> {
        val u = Uri.parse(rawUrl.trim())
        if (u.scheme != "https" || u.host.isNullOrBlank()) return null to "The project address starts with https://"
        val key = rawKey.trim()
        if (key.startsWith("sb_secret_")) return null to "That's a secret key. Use the publishable key: a secret key must never be on a phone."
        val role = if (key.count { it == '.' } == 2) runCatching {
            JSONObject(String(android.util.Base64.decode(key.split(".")[1], android.util.Base64.URL_SAFE or android.util.Base64.NO_PADDING or android.util.Base64.NO_WRAP))).optString("role")
        }.getOrNull() else null
        if (role == "service_role") return null to "That's the service key. Use the anon or publishable key: the service key must never be on a phone."
        val looksPublic = Regex("sb_publishable_[A-Za-z0-9_-]{10,200}").matches(key) || role == "anon"
        if (!looksPublic) return null to "That doesn't look like a publishable key (sb_publishable_...)."
        return ("https://${u.authority}" to key) to null
    }

    fun setServer(ctx: Context, url: String, key: String) {
        val p = prefs(ctx)
        val edit = p.edit().putString(SERVER_URL, url).putString(SERVER_KEY, key)
        val mullo = if (isOwn(ctx)) null else p.getString(SESSION, null)
        if (mullo != null) edit.putString(MULLO_SESSION, mullo)
        edit.remove(SESSION).apply()
    }

    fun useMullo(ctx: Context) {
        val p = prefs(ctx)
        val mullo = p.getString(MULLO_SESSION, null)
        val edit = p.edit().remove(SERVER_URL).remove(SERVER_KEY).remove(MULLO_SESSION)
        if (mullo != null) edit.putString(SESSION, mullo) else edit.remove(SESSION)
        edit.apply()
    }
}

class WatchAudio(private val ctx: Context) : WebViewAssetLoader.PathHandler {
    override fun handle(path: String): WebResourceResponse? {
        if (!Inbox.validId(path)) return null
        val f = Inbox.audio(ctx, path)
        if (!f.exists()) return null
        return WebResourceResponse("audio/mp4", null, 200, "OK", mapOf("Cache-Control" to "no-store"), FileInputStream(f))
    }
}

object Bridge {
    private const val PREFS = "mullo"
    private const val KEY = "bridge_url"
    private const val PRO_KEY = "pro_key_sealed"

    const val PRO_URL = "https://mullo.lizai.io"
    private val PRO_KEY_SHAPE = Regex("echo_[A-Za-z0-9_-]{20,100}")

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun url(ctx: Context): String? = if (BuildConfig.LOCAL_WEB) prefs(ctx).getString(KEY, null) else null

    fun effectiveUrl(ctx: Context): String? =
        if (proKey(ctx) != null || ownKey(ctx) != null || ownSttKey(ctx) != null) PRO_URL else url(ctx)

    fun appUrl(ctx: Context): String = effectiveUrl(ctx) ?: PRO_URL

    fun watchUrl(ctx: Context): String? =
        effectiveUrl(ctx) ?: PRO_URL.takeIf { Cloud.hasMulloSession(ctx) }

    fun proKey(ctx: Context): String? = prefs(ctx).getString(PRO_KEY, null)?.let(SecretBox::open)

    fun setProKey(ctx: Context, raw: String): String? {
        val key = raw.trim()
        if (!PRO_KEY_SHAPE.matches(key)) return "That doesn't look like a Mullo Pro key (it starts with echo_)."
        prefs(ctx).edit().putString(PRO_KEY, SecretBox.seal(key)).apply()
        return null
    }

    fun clearProKey(ctx: Context) = prefs(ctx).edit().remove(PRO_KEY).apply()

    private const val OWN_KEY = "own_ai_sealed"
    private val OWN_KEY_SHAPE = Regex("mk1\\.[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]{20,2000}")

    fun ownKey(ctx: Context): String? = sealedKey(ctx, OWN_KEY)
    fun setOwnKey(ctx: Context, sealed: String): String? = keepSealedKey(ctx, OWN_KEY, sealed)
    fun clearOwnKey(ctx: Context) = prefs(ctx).edit().remove(OWN_KEY).apply()

    private const val OWN_STT_KEY = "own_stt_sealed"

    fun ownSttKey(ctx: Context): String? = sealedKey(ctx, OWN_STT_KEY)
    fun setOwnSttKey(ctx: Context, sealed: String): String? = keepSealedKey(ctx, OWN_STT_KEY, sealed)
    fun clearOwnSttKey(ctx: Context) = prefs(ctx).edit().remove(OWN_STT_KEY).apply()

    private fun sealedKey(ctx: Context, slot: String): String? = prefs(ctx).getString(slot, null)?.let(SecretBox::open)

    private fun keepSealedKey(ctx: Context, slot: String, sealed: String): String? {
        if (!OWN_KEY_SHAPE.matches(sealed)) return "That key didn't come back from Mullo's server as expected."
        prefs(ctx).edit().putString(slot, SecretBox.seal(sealed)).apply()
        return null
    }

    fun set(ctx: Context, raw: String?): String? {
        val u = raw?.trim()?.let(Uri::parse) ?: return null
        if (u.scheme != "https" || u.host.isNullOrBlank()) return null
        val clean = "https://${u.authority}"
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, clean).apply()
        return clean
    }
}
