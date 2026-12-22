package app.mullo.phone

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.provider.CalendarContract
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.Calendar

object Inbox {
    const val PATH_OFFER = "/mullo/offer"
    const val PATH_FILE = "/mullo/file/"
    const val PATH_ACK = "/mullo/ack"
    const val PATH_REPLY = "/mullo/reply"
    const val PATH_DELETE = "/mullo/delete"
    const val PATH_FORGET = "/mullo/forget"

    private val ID = Regex("[0-9]{8}-[0-9]{6}")
    fun validId(id: String) = ID.matches(id)

    fun dir(ctx: Context): File = File(ctx.filesDir, "inbox").apply { mkdirs() }
    fun part(ctx: Context, id: String) = File(dir(ctx), "$id.m4a.part")
    fun audio(ctx: Context, id: String) = File(dir(ctx), "$id.m4a")
    fun offer(ctx: Context, id: String) = File(dir(ctx), "$id.offer.json")
    fun received(ctx: Context, id: String) = File(dir(ctx), "$id.json")

    fun parseFilePath(path: String): Triple<String, Long, String>? {
        if (!path.startsWith(PATH_FILE)) return null
        val parts = path.removePrefix(PATH_FILE).split("/")
        if (parts.size != 3) return null
        val id = parts[0]
        if (!validId(id)) return null
        val size = parts[1].toLongOrNull() ?: return null
        return Triple(id, size, parts[2])
    }

    fun sha256(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    fun pending(ctx: Context): JSONArray {
        val out = JSONArray()
        dir(ctx).listFiles { f -> f.name.endsWith(".json") && !f.name.endsWith(".offer.json") && !f.name.endsWith(".ai.json") }
            ?.sortedBy { it.name }
            ?.forEach { f ->
                val id = f.name.removeSuffix(".json")
                if (!validId(id) || !audio(ctx, id).exists()) return@forEach
                val entry = JSONObject(f.readText())
                val ai = WatchAi.result(ctx, id).takeIf { it.exists() }
                    ?.let { runCatching { JSONObject(it.readText()) }.getOrNull() }
                    ?: WatchAi.job(ctx, id).takeIf { it.exists() }
                        ?.let { runCatching { JSONObject(it.readText()) }.getOrNull() }
                        ?.let { JSONObject().put("state", "sent").put("job", it) }
                ai?.let { entry.put("ai", it) }
                val lock = WatchAi.lock(ctx, id)
                if (lock.exists() && System.currentTimeMillis() - lock.lastModified() < WatchAi.STALE_MS) entry.put("ai_state", "working")
                out.put(entry)
            }
        return out
    }

    fun release(ctx: Context, id: String) {
        if (!validId(id)) return
        audio(ctx, id).delete()
        received(ctx, id).delete()
        WatchAi.result(ctx, id).delete()
        WatchAi.job(ctx, id).delete()
    }
}

class MulloNativeJs(private val ctx: Context) {
    @JavascriptInterface
    fun setProKey(key: String): String = Bridge.setProKey(ctx, key) ?: "ok"

    @JavascriptInterface
    fun clearProKey() = Bridge.clearProKey(ctx)

    @JavascriptInterface
    fun recordingStarted(): String = MicService.start(ctx)

    @JavascriptInterface
    fun recordingStopped() = MicService.stop(ctx)

    @JavascriptInterface
    fun appBuild(): String = BuildConfig.VERSION_CODE.toString()

    @JavascriptInterface
    fun pushInfo(): String = Push.info(ctx)

    @JavascriptInterface
    fun micAllowed(): Boolean =
        ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED

    @JavascriptInterface
    fun openAppSettings() {
        val page = Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:${ctx.packageName}"))
        MainActivity.openPage?.invoke(page) ?: runCatching { ctx.startActivity(page.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    @JavascriptInterface
    fun setOwnKey(sealed: String): String = Bridge.setOwnKey(ctx, sealed) ?: "ok"

    @JavascriptInterface
    fun clearOwnKey() = Bridge.clearOwnKey(ctx)

    @JavascriptInterface
    fun setOwnSttKey(sealed: String): String = Bridge.setOwnSttKey(ctx, sealed) ?: "ok"

    @JavascriptInterface
    fun clearOwnSttKey() = Bridge.clearOwnSttKey(ctx)

    @JavascriptInterface
    fun handoverBegin() = Handover.begin(ctx)

    @JavascriptInterface
    fun handoverPut(kind: String, id: String, chunk: String): Boolean = Handover.put(ctx, kind, id, chunk)

    @JavascriptInterface
    fun handoverSeal(manifest: String): Boolean {
        val ok = Handover.seal(ctx, manifest)
        if (ok) MainActivity.afterExport?.invoke()
        return ok
    }

    @JavascriptInterface
    fun handoverPending(): Boolean = Handover.pending(ctx)

    @JavascriptInterface
    fun handoverManifest(): String = Handover.manifest(ctx)

    @JavascriptInterface
    fun handoverDone() = Handover.done(ctx)

    @JavascriptInterface
    fun setServer(url: String, key: String): String {
        val (clean, why) = Cloud.check(url, key)
        if (clean == null) return why ?: "That server can't be used."
        val ask = MainActivity.askServer ?: return "Open Mullo to change the server."
        ask(clean.first, clean.second)
        return "asked"
    }

    @JavascriptInterface
    fun finishServerChange(ok: Boolean) { MainActivity.finishServer?.invoke(ok) }

    @JavascriptInterface
    fun useMulloServer(): String {
        val ask = MainActivity.askServer ?: return "Open Mullo to change the server."
        ask(null, null)
        return "asked"
    }

    @JavascriptInterface
    fun saveSession(json: String) = Cloud.saveSession(ctx, json)

    @JavascriptInterface
    fun loadSession(): String = Cloud.loadSession(ctx)

    @JavascriptInterface
    fun clearSession() = Cloud.clearSession(ctx)

    @JavascriptInterface
    fun saveMulloSession(json: String) = Cloud.saveMulloSession(ctx, json)

    @JavascriptInterface
    fun loadMulloSession(): String = Cloud.loadMulloSession(ctx)

    @JavascriptInterface
    fun clearMulloSession() = Cloud.clearMulloSession(ctx)

    @JavascriptInterface
    fun setReminders(json: String) = Reminders.save(ctx, json)

    @JavascriptInterface
    fun reminderTaps(): String = Reminders.taps(ctx)

    @JavascriptInterface
    fun reminderTapsDone(json: String) = Reminders.tapsDone(ctx, json)

    @JavascriptInterface
    fun exactAlarmsAllowed(): Boolean = Reminders.exactAllowed(ctx)

    @JavascriptInterface
    fun morningSummary(): Boolean = true

    @JavascriptInterface
    fun eveningSummary(): Boolean = true

    @JavascriptInterface
    fun afternoonCheck(): Boolean = true

    @JavascriptInterface
    fun afternoonOwn(): Boolean = true

    @JavascriptInterface
    fun nudgeAnswers(): String = Afternoon.answers(ctx)

    @JavascriptInterface
    fun nudgeAnswersDone(json: String) = Afternoon.answersDone(ctx, json)

    @JavascriptInterface
    fun askExactAlarms() = Reminders.askExact(ctx)

    @JavascriptInterface
    fun proKeyHint(): String = Bridge.proKey(ctx)?.takeLast(4) ?: ""

    @JavascriptInterface
    fun setAiPrefs(json: String): Boolean = WatchAi.setPrefs(ctx, json)

    @JavascriptInterface
    fun shareText(title: String, text: String) {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, title.take(200))
            putExtra(Intent.EXTRA_TEXT, text.take(MAX_SHARE))
        }
        val chooser = Intent.createChooser(send, title.take(200)).apply {
            putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(ctx, MainActivity::class.java)))
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        ctx.startActivity(chooser)
    }

    @JavascriptInterface
    fun saveFileBegin(name: String, mime: String): String = Downloads.begin(ctx, name, mime)

    @JavascriptInterface
    fun saveFileAppend(id: String, base64: String): Boolean = Downloads.append(ctx, id, base64)

    @JavascriptInterface
    fun saveFileFinish(id: String): Boolean = Downloads.finish(ctx, id)

    @JavascriptInterface
    fun saveFileCancel(id: String) = Downloads.cancel(ctx, id)

    @JavascriptInterface
    fun shareFile(name: String, mime: String, base64: String): Boolean {
        val ext = when (mime) { "image/png" -> "png"; "application/pdf" -> "pdf"; else -> return false }
        val bytes = try { android.util.Base64.decode(base64, android.util.Base64.DEFAULT) } catch (_: IllegalArgumentException) { return false }
        if (bytes.isEmpty() || bytes.size > MAX_SHARE_FILE) return false
        val dir = File(ctx.cacheDir, "share").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val base = name.replace(Regex("[^\\p{L}\\p{N} _-]+"), " ").trim().take(60).ifEmpty { "Mullo note" }
        val file = File(dir, "$base.$ext")
        file.writeBytes(bytes)
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.share", file)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_SUBJECT, base)
            putExtra(Intent.EXTRA_STREAM, uri)
            clipData = ClipData.newRawUri(base, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(send, base).apply {
            putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(ctx, MainActivity::class.java)))
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        ctx.startActivity(chooser)
        return true
    }

    @JavascriptInterface
    fun shareTextFile(title: String, caption: String, text: String) {
        val dir = File(ctx.cacheDir, "share").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val name = title.replace(Regex("[^\\p{L}\\p{N} _-]+"), " ").trim().take(60).ifEmpty { "Mullo note" }
        val file = File(dir, "$name.txt")
        file.writeText(text)
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.share", file)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, title.take(200))
            putExtra(Intent.EXTRA_TEXT, caption.take(MAX_SHARE))
            putExtra(Intent.EXTRA_STREAM, uri)
            clipData = ClipData.newRawUri(name, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(send, title.take(200)).apply {
            putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(ctx, MainActivity::class.java)))
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        ctx.startActivity(chooser)
    }

    @JavascriptInterface
    fun addToCalendar(title: String, description: String, date: String): Boolean =
        insertEvent(title, description, date, null, 0, null)

    @JavascriptInterface
    fun addEvent(json: String): Boolean {
        val o = runCatching { JSONObject(json) }.getOrNull() ?: return false
        val time = o.optString("time").takeIf { Regex("^\\d{2}:\\d{2}$").matches(it) }
        val rrule = o.optString("rrule").removePrefix("RRULE:").takeIf { Regex("^FREQ=(DAILY|WEEKLY|MONTHLY)(;COUNT=\\d{1,3})?$").matches(it) }
        val minutes = o.optInt("minutes", 60).coerceIn(5, 24 * 60)
        return insertEvent(o.optString("title"), o.optString("description"), o.optString("date"), time, minutes, rrule)
    }

    private fun insertEvent(title: String, description: String, date: String, clock: String?, minutes: Int, rrule: String?): Boolean {
        val m = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$").find(date) ?: return false
        val (y, mo, d) = m.destructured
        val start = Calendar.getInstance().apply {
            clear()
            set(y.toInt(), mo.toInt() - 1, d.toInt())
            clock?.let { set(Calendar.HOUR_OF_DAY, it.take(2).toInt()); set(Calendar.MINUTE, it.takeLast(2).toInt()) }
        }.timeInMillis
        val insert = Intent(Intent.ACTION_INSERT).apply {
            data = CalendarContract.Events.CONTENT_URI
            putExtra(CalendarContract.Events.TITLE, title.take(500))
            if (description.isNotBlank()) putExtra(CalendarContract.Events.DESCRIPTION, description.take(5_000))
            putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, clock == null)
            putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start)
            putExtra(CalendarContract.EXTRA_EVENT_END_TIME, start + (if (clock == null) 86_400_000L else minutes * 60_000L))
            if (rrule != null) putExtra(CalendarContract.Events.RRULE, rrule)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try { ctx.startActivity(insert); true } catch (_: ActivityNotFoundException) { false }
    }

    @JavascriptInterface
    fun copyText(text: String) {
        val clip = ctx.getSystemService(ClipboardManager::class.java) ?: return
        clip.setPrimaryClip(ClipData.newPlainText("Mullo", text.take(MAX_SHARE)))
    }

    private companion object {
        const val MAX_SHARE = 200_000
        const val MAX_SHARE_FILE = 15_000_000
    }
}

class MulloWatchJs(private val ctx: Context) {
    @JavascriptInterface
    fun list(): String = Inbox.pending(ctx).toString()

    @JavascriptInterface
    fun done(id: String) = Inbox.release(ctx, id)

    @JavascriptInterface
    fun deletes(): String = WatchAi.pendingDeletes(ctx).toString()

    @JavascriptInterface
    fun deletesDone(json: String) = WatchAi.deletesDone(ctx, json)

    @JavascriptInterface
    fun sendReply(json: String): Boolean {
        val reply = runCatching { org.json.JSONObject(json) }.getOrNull() ?: return false
        val app = ctx.applicationContext
        Thread {
            val watches = WatchAi.replyWatches(app)
            if (watches.isNotEmpty()) WatchAi.sendReply(app, watches, WatchAi.withThread(app, reply))
        }.start()
        return true
    }
}
