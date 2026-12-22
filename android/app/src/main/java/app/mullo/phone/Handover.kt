package app.mullo.phone

import android.content.Context
import android.util.Base64
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

object Handover {
    const val BUNDLED = "bundled"
    const val EXPORTED = "exported"
    const val LIVE = "live"
    private const val HOME = "web_home"
    private const val OLD_CLEARED = "web_old_cleared"
    private val NAME = Regex("[A-Za-z0-9_-]{1,80}")

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("mullo", Context.MODE_PRIVATE)
    private fun dir(ctx: Context) = File(ctx.filesDir, "handover")
    private fun manifestFile(ctx: Context) = File(dir(ctx), "manifest.json")

    fun home(ctx: Context): String = prefs(ctx).getString(HOME, BUNDLED) ?: BUNDLED

    fun begin(ctx: Context) {
        if (home(ctx) != BUNDLED) return
        dir(ctx).deleteRecursively()
        dir(ctx).mkdirs()
    }

    fun put(ctx: Context, kind: String, id: String, chunk: String): Boolean {
        if (home(ctx) != BUNDLED) return false
        val d = dir(ctx)
        return when (kind) {
            "rows" -> NAME.matches(id) && File(d, "rows").let { it.mkdirs(); File(it, "$id.jsonl").appendText(chunk); true }
            "keys" -> { d.mkdirs(); File(d, "keys.jsonl").appendText(chunk); true }
            "audio" -> NAME.matches(id) && File(d, "audio").let {
                it.mkdirs()
                FileOutputStream(File(it, id), true).use { out -> out.write(Base64.decode(chunk, Base64.DEFAULT)) }
                true
            }
            else -> false
        }
    }

    fun seal(ctx: Context, manifest: String): Boolean {
        if (home(ctx) != BUNDLED || runCatching { JSONObject(manifest) }.isFailure) return false
        dir(ctx).mkdirs()
        manifestFile(ctx).writeText(manifest)
        return prefs(ctx).edit().putString(HOME, EXPORTED).commit()
    }

    fun pending(ctx: Context) = home(ctx) == EXPORTED && manifestFile(ctx).exists()
    fun manifest(ctx: Context): String = if (pending(ctx)) manifestFile(ctx).readText() else ""

    fun done(ctx: Context) {
        if (home(ctx) != EXPORTED) return
        if (prefs(ctx).edit().putString(HOME, LIVE).commit()) dir(ctx).deleteRecursively()
    }

    fun serve(ctx: Context, path: String): WebResourceResponse? {
        if (!pending(ctx)) return null
        val d = dir(ctx)
        val (file, type) = when {
            path == "keys" -> File(d, "keys.jsonl") to "text/plain"
            path.startsWith("rows/") && NAME.matches(path.removePrefix("rows/")) -> File(d, "rows/${path.removePrefix("rows/")}.jsonl") to "text/plain"
            path.startsWith("audio/") && NAME.matches(path.removePrefix("audio/")) -> File(d, "audio/${path.removePrefix("audio/")}") to "application/octet-stream"
            else -> return null
        }
        val body = if (file.exists()) FileInputStream(file) else java.io.ByteArrayInputStream(ByteArray(0))
        return WebResourceResponse(type, if (type == "text/plain") "utf-8" else null, 200, "OK", mapOf("Cache-Control" to "no-store"), body)
    }

    fun clearOldIfDue(ctx: Context) {
        if (home(ctx) != LIVE || prefs(ctx).getBoolean(OLD_CLEARED, false)) return
        WebStorage.getInstance().deleteOrigin(APP_ORIGIN)
        prefs(ctx).edit().putBoolean(OLD_CLEARED, true).apply()
    }
}
