package app.mullo.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Build
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.google.android.gms.tasks.Tasks
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.Wearable
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteOrder
import java.time.LocalDate
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.math.log10
import kotlin.math.sqrt

object WatchAi {
    private const val TAG = "Mullo"
    private const val PREFS = "mullo"
    private const val AI_PREFS = "ai_prefs"
    private const val CHANNEL = "watch"
    private const val CHANNEL_QUIET = "watch_quiet"
    private const val CAP_REPLIES = "mullo_watch_replies"
    private const val NOTIFY_ID = 7
    const val STALE_MS = 5 * 60_000L

    fun result(ctx: Context, id: String) = File(Inbox.dir(ctx), "$id.ai.json")
    fun lock(ctx: Context, id: String) = File(Inbox.dir(ctx), "$id.ai.lock")
    fun job(ctx: Context, id: String) = File(Inbox.dir(ctx), "$id.ai.job")

    private val KEEP_CHOICES = setOf("collected", "1h", "6h", "24h")
    private const val POLL_MS = 3_000L
    private const val COLLECT_FOR_MS = 7 * 60_000L

    private class HttpError(val code: Int, path: String, val reason: String? = null, val words: String? = null) :
        Exception("$path → $code" + (reason?.let { " $it" } ?: ""))
    private val REASON = Regex("[a-z0-9_]{1,40}")
    private class JobFailed(message: String, val code: String) : Exception(message)
    private const val OWN_KEY_RETRY = "own_key_retry"

    private class OwnKeys(val thinking: String?, val transcription: String?) {
        val any get() = thinking != null || transcription != null
    }

    private const val TICKET_OWN = "own"
    private const val LOST_ON_THEIR_KEY =
        "Mullo's server no longer has this transcription, and your key's company may have billed you for it. Open the note and try again"

    private fun plain(e: Throwable): String =
        if (e is HttpError || e is java.io.IOException || e is IllegalStateException) "${e.javaClass.simpleName}: ${e.message}"
        else e.javaClass.simpleName

    private const val MAX_JOB_AUDIO_BYTES = 44L * 1024 * 1024
    private const val DEFAULT_CONFIRM_LONG_MINUTES = 120L
    const val RETRY_FOR_MS = 30L * 60 * 1000

    private fun longText(durationMs: Long): String {
        if (durationMs <= 0) return "Long watch note. Open Mullo to transcribe it."
        val min = maxOf(1L, (durationMs + 59_999) / 60_000)
        val words = if (min < 60) "$min min" else if (min % 60 == 0L) "${min / 60} h" else "${min / 60} h ${min % 60} min"
        return "Long watch note ($words). Open Mullo to transcribe it."
    }

    fun setPrefs(ctx: Context, json: String): Boolean {
        if (json.length > 64_000) return false
        val ok = runCatching { JSONObject(json) }.isSuccess
        if (ok) ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(AI_PREFS, json).apply()
        return ok
    }

    private fun prefs(ctx: Context): JSONObject? =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(AI_PREFS, null)?.let { runCatching { JSONObject(it) }.getOrNull() }

    fun canRun(ctx: Context) = Bridge.watchUrl(ctx) != null && prefs(ctx) != null

    private fun bearer(ctx: Context, base: String): String? =
        if (base == Bridge.PRO_URL) Cloud.accessToken(ctx) ?: Bridge.proKey(ctx) else null

    fun enqueue(ctx: Context, id: String) {
        val req = OneTimeWorkRequestBuilder<WatchAiJob>()
            .setInputData(workDataOf("id" to id, "since" to System.currentTimeMillis()))
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, java.util.concurrent.TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("watch-ai-$id", ExistingWorkPolicy.KEEP, req)
    }

    private fun later(ctx: Context, id: String, why: String) {
        Log.i(TAG, "watch note $id: waits for this phone ($why)")
        val req = OneTimeWorkRequestBuilder<WatchAiJob>()
            .setInputData(workDataOf("id" to id))
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build())
            .setInitialDelay(if (why == "battery") 0L else 15L, java.util.concurrent.TimeUnit.MINUTES)
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("watch-ai-wait-$id", ExistingWorkPolicy.REPLACE, req)
    }

    fun run(ctx: Context, id: String): Boolean {
        val audio = Inbox.audio(ctx, id)
        if (!audio.exists() || result(ctx, id).exists()) return true
        val base = Bridge.watchUrl(ctx) ?: return true
        val p = prefs(ctx) ?: return true
        val leave = p.optBoolean("leave_to_app", false)
        val leftToApp = {
            Log.i(TAG, "watch note $id: left for the app (leave_to_app)")
            notify(ctx, "Recording from your watch", "Open Mullo to transcribe it.", id)
            true
        }
        if (leave && (OnPhone.isOn(ctx) || !job(ctx, id).exists())) return leftToApp()
        val keys = OwnKeys(Bridge.ownKey(ctx), Bridge.ownSttKey(ctx))
        if (base == Bridge.PRO_URL) {
            if (!Cloud.hasMulloSession(ctx)) return true
            if (Cloud.accessToken(ctx) == null) return false
        }
        lock(ctx, id).writeText(System.currentTimeMillis().toString())
        try {
            val meta = Inbox.received(ctx, id).takeIf { it.exists() }?.readText()?.let(::JSONObject) ?: JSONObject()
            val durationMs = meta.optLong("duration_ms", 0)

            if (!OnPhone.isOn(ctx) && !job(ctx, id).exists()) {
                val longMinutes = if (p.has("confirm_long_minutes")) p.optLong("confirm_long_minutes", 0) else DEFAULT_CONFIRM_LONG_MINUTES
                val tooLong = longMinutes > 0 && durationMs > longMinutes * 60_000
                if (tooLong || audio.length() > MAX_JOB_AUDIO_BYTES) {
                    Log.i(TAG, "watch note $id: long (${durationMs / 60_000} min, ${audio.length()} bytes), left for the app")
                    notify(ctx, "Recording from your watch", longText(durationMs), id)
                    return true
                }
            }

            val check = Silence.check(audio)
            val ranges = check.remove("ranges") as? JSONArray
            if (check.optBoolean("checked") && !check.optBoolean("speech")) {
                write(ctx, id, JSONObject().put("state", "silent").put("check", check))
                notify(ctx, "No speech heard in your watch note", "Nothing was sent to the AI.", id)
                return true
            }

            val listen = p.optString("listen").takeIf { it.isNotBlank() && it != "auto" }
            val target = p.optString("target").takeIf { it.isNotBlank() && it != "null" }
            val vocabulary = p.optJSONArray("vocabulary") ?: JSONArray()
            val options = JSONObject()
                .put("lang", listen ?: JSONObject.NULL)
                .put("out", target ?: JSONObject.NULL)
                .put("vocabulary", JSONArray().also { a -> for (i in 0 until minOf(vocabulary.length(), 60)) a.put(vocabulary.optString(i)) })
                .put("duration_ms", if (durationMs > 0) durationMs else JSONObject.NULL)
                .put("mime", "audio/mp4")
                .put("speech", if (ranges != null && check.optLong("audioMs") > 0)
                    JSONObject().put("ranges", ranges).put("duration_ms", check.optLong("audioMs")) else JSONObject.NULL)
            val keep = p.optString("keep").takeIf { it in KEEP_CHOICES }
            keep?.let { options.put("keep", it) }
            val onPhone = if (OnPhone.isOn(ctx)) {
                if (!p.optBoolean("ai_open", true)) {
                    notify(ctx, "Recording from your watch", "Open Mullo to transcribe it.", id)
                    return true
                }
                when (val why = OnPhone.whyNot(ctx, listen, target)) {
                    null -> try { OnPhone.transcribe(ctx, audio) } catch (e: Exception) {
                        Log.i(TAG, "watch note $id: on-phone failed (${e.message})")
                        return false
                    }
                    "battery", "hot", "not downloaded yet" -> { later(ctx, id, why); return true }
                    else -> return true
                }
            } else null
            val collected = if (onPhone == null) earlier(ctx, id, base, keys, listen, target) else null
            val (transcript, jobId) = when {
                onPhone != null -> JSONObject().put("segments", onPhone).put("engine", "phone") to null
                collected != null -> collected
                leave -> return leftToApp()
                else -> {
                    if (audio.length() > MAX_JOB_AUDIO_BYTES) {
                        notify(ctx, "Recording from your watch", longText(durationMs), id)
                        return true
                    }
                    val boundary = "mullo" + UUID.randomUUID().toString().replace("-", "")
                    val form = ByteArrayOutputStream().apply {
                        fun text(s: String) = write(s.toByteArray(Charsets.UTF_8))
                        text("--$boundary\r\nContent-Disposition: form-data; name=\"options\"\r\nContent-Type: application/json\r\n\r\n")
                        text(options.toString())
                        text("\r\n--$boundary\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"audio\"\r\nContent-Type: audio/mp4\r\n\r\n")
                        write(audio.readBytes())
                        text("\r\n--$boundary--\r\n")
                    }.toByteArray()
                    send(ctx, id, base, "multipart/form-data; boundary=$boundary", form, keys, listen, target)
                }
            }
            val gotIt = { if (keep == "collected" && jobId != null) release(ctx, base, jobId, keys) }
            val segments = transcript.optJSONArray("segments") ?: JSONArray()
            if (segments.length() == 0) {
                write(ctx, id, JSONObject().put("state", "silent").put("check", check))
                gotIt()
                notify(ctx, "No speech heard in your watch note", "Nothing came back from the AI.", id)
                return true
            }
            val language = target ?: listen
            val body = JSONObject()
                .put("segments", segments)
                .put("template", p.opt("template") ?: "general")
                .put("language", language ?: JSONObject.NULL)
                .put("today", LocalDate.now().toString())
                .put("vocabulary", vocabulary)
            if (p.optBoolean("own_words", true)) body.put("ownWords", true)
            meta.optJSONArray("pauses")?.let { if (it.length() > 0) body.put("pauses", it) }
            val processed = post(base, "/api/process", bearer(ctx, base), "application/json", body.toString().toByteArray(), keys)

            if (!audio.exists()) return true
            val ready = JSONObject()
                .put("state", "done")
                .put("check", check)
                .put("template_id", p.optString("template_id", "general"))
                .put("transcript", JSONObject().put("segments", segments).put("language", language ?: JSONObject.NULL)
                    .put("engine", transcript.optString("engine", "ai"))
                    .apply { transcript.optJSONObject("partial")?.let { put("partial", it) } })
                .put("processed", processed)
            write(ctx, id, ready)
            gotIt()
            val tasks = processed.optJSONArray("actions")?.let { a -> (0 until a.length()).map { a.optJSONObject(it)?.optString("label").orEmpty() } } ?: emptyList()
            val title = processed.optString("title").ifBlank { "Watch note" }
            val summary = if (tasks.isEmpty()) "No tasks in it." else "${tasks.size} task${if (tasks.size > 1) "s" else ""}: ${tasks.joinToString(" · ")}"
            Reminders.early(ctx, id, title, processed.optJSONArray("actions"))
            val watches = replyWatches(ctx)
            val thread = threadFor(ctx, meta.optString("parent"), id)
            val said = saidOf(segments)
            rememberThread(ctx, id, thread, said)
            val plain = JSONObject().put("note", id).put("title", title).put("kind", "ready")
                .put("lines", JSONArray().put(summary)).put("at", System.currentTimeMillis())
                .put("thread", thread).put("said", said).put("who", "mullo")
            val delivered = watches.isNotEmpty() && sendReply(ctx, watches, plain)
            notify(ctx, "Ready: $title", summary, id, localOnly = delivered, quiet = delivered)
            if (watches.isNotEmpty()) rememberTitle(ctx, id, title)
            val answer = handToAccount(ctx, base, id, keep, meta, ready)
            answer?.optString("account")?.takeIf { it == "saved" || it == "there" }?.let { state ->
                if (audio.exists()) write(ctx, id, JSONObject(ready.toString())
                    .put("account", JSONObject().put("state", state).put("recording", answer.optString("recording"))))
            }
            answer?.optJSONObject("reply")?.optJSONArray("lines")?.takeIf { it.length() > 0 && watches.isNotEmpty() }?.let { lines ->
                sendReply(ctx, watches, JSONObject(plain.toString())
                    .put("kind", answer.optJSONObject("reply")?.optString("kind")?.ifBlank { null } ?: "ready")
                    .put("lines", lines).put("at", System.currentTimeMillis()))
            }
            return true
        } catch (e: HttpError) {
            Log.i(TAG, "watch note $id: AI refused (${e.message})")
            if (e.code in 400..499 && e.code != 408 && e.code != 429) {
                notify(ctx, "Recording from your watch", "Open Mullo to transcribe it.", id)
                return true
            }
            return false
        } catch (e: JobFailed) {
            if (e.code == OWN_KEY_RETRY) {
                if (audio.exists()) write(ctx, id, JSONObject().put("state", "failed").put("error", e.message).put("code", e.code))
                notify(ctx, "Couldn't transcribe your watch note", "Open Mullo to see why and try again.", id)
                return true
            }
            Log.i(TAG, "watch note $id: transcription failed (${e.code.takeIf(REASON::matches) ?: "no code"})")
            return false
        } catch (e: Exception) {
            Log.i(TAG, "watch note $id: AI not reached (${plain(e)})")
            return false
        } finally {
            lock(ctx, id).delete()
            MainActivity.onWatchRecording?.invoke()
        }
    }

    private fun write(ctx: Context, id: String, json: JSONObject) {
        val tmp = File(Inbox.dir(ctx), "$id.ai.json.part")
        tmp.writeText(json.toString())
        if (tmp.renameTo(result(ctx, id))) job(ctx, id).delete()
    }

    private fun earlier(ctx: Context, id: String, base: String, keys: OwnKeys, listen: String?, target: String?): Pair<JSONObject, String?>? {
        val ticket = job(ctx, id)
        val saved = ticket.takeIf { it.exists() }?.let { runCatching { JSONObject(it.readText()) }.getOrNull() }
            ?.takeIf { it.opt("language") == (listen ?: JSONObject.NULL) && it.opt("target") == (target ?: JSONObject.NULL) }
        val jobId = saved?.optString("id")?.takeIf { it.isNotBlank() }
        if (saved == null || jobId == null) return null
        collect(ctx, id, base, jobId, keys)?.let { return it to jobId }
        val onTheirKey = if (saved.has(TICKET_OWN)) saved.optBoolean(TICKET_OWN) else keys.any
        if (onTheirKey) throw JobFailed(LOST_ON_THEIR_KEY, OWN_KEY_RETRY)
        ticket.delete()
        return null
    }

    private fun send(ctx: Context, id: String, base: String, type: String, form: ByteArray, keys: OwnKeys,
                     listen: String?, target: String?): Pair<JSONObject, String?> {
        val ticket = job(ctx, id)
        ticket.delete()

        val started = try {
            theirKey { post(base, "/api/transcribe/jobs", bearer(ctx, base), type, form, keys) }
        } catch (e: HttpError) {
            if (e.code != 404) throw e
            return theirKey { post(base, "/api/transcribe", bearer(ctx, base), type, form, keys) } to null
        }
        val jobId = started.optString("job").ifBlank { throw IllegalStateException("no job id") }
        val tmp = File(Inbox.dir(ctx), "$id.ai.job.part")
        tmp.writeText(JSONObject().put("id", jobId).put("language", listen ?: JSONObject.NULL)
            .put("target", target ?: JSONObject.NULL).put(TICKET_OWN, keys.any).toString())
        tmp.renameTo(ticket)
        val out = collect(ctx, id, base, jobId, keys)
            ?: throw if (keys.any) JobFailed(LOST_ON_THEIR_KEY, OWN_KEY_RETRY) else IllegalStateException("the server lost the transcription")
        return out to jobId
    }

    private fun <T> theirKey(call: () -> T): T = try {
        call()
    } catch (e: HttpError) {
        if (e.reason != OWN_KEY_RETRY) throw e
        throw JobFailed(e.words ?: "transcription failed", OWN_KEY_RETRY)
    }

    private fun handToAccount(ctx: Context, base: String, id: String, keep: String?, meta: JSONObject, ready: JSONObject): JSONObject? {
        if (base != Bridge.PRO_URL || Cloud.isOwn(ctx)) return null
        if (isDeleted(ctx, id)) return null
        val token = Cloud.accessToken(ctx, minSeconds = 15 * 60) ?: Cloud.accessToken(ctx) ?: return null
        val entry = JSONObject()
        for (k in listOf("started_at", "duration_ms", "battery_start", "battery_end", "pauses")) meta.opt(k)?.let { entry.put(k, it) }
        meta.optString("parent").takeIf { Inbox.validId(it) && it != id }?.let { entry.put("parent", it) }
        entry.put("tz", java.util.TimeZone.getDefault().id)
        val body = JSONObject().put("id", id).put("entry", entry).put("ai", ready)
        keep?.let { body.put("keep", it) }
        return runCatching { request(base, "/api/inbox", token, "application/json", body.toString().toByteArray(Charsets.UTF_8), null) }
            .onFailure { Log.i(TAG, "watch note $id: not handed to the account (${plain(it)}); it waits on this phone") }
            .getOrNull()
    }

    private const val REPLY_TITLES = "watch_reply_titles"
    private const val MAX_REPLY_TITLES = 20

    private fun rememberTitle(ctx: Context, id: String, title: String) {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val kept = runCatching { JSONObject(p.getString(REPLY_TITLES, null) ?: "{}") }.getOrDefault(JSONObject())
        kept.remove(id)
        kept.put(id, title.take(200))
        while (kept.length() > MAX_REPLY_TITLES) kept.remove(kept.keys().next())
        p.edit().putString(REPLY_TITLES, kept.toString()).apply()
    }

    private const val REPLY_THREADS = "watch_reply_threads"
    private const val SAID_CHARS = 140

    fun saidOf(segments: JSONArray): String {
        val text = (0 until segments.length()).joinToString(" ") { segments.optJSONObject(it)?.optString("text").orEmpty().trim() }
            .replace(Regex("\\s+"), " ").trim()
        if (text.length <= SAID_CHARS) return text
        return text.take(SAID_CHARS - 1).replace(Regex("\\s+\\S*$"), "") + "…"
    }

    private fun threadFor(ctx: Context, parent: String, id: String): String {
        if (!Inbox.validId(parent) || parent == id) return id
        return threadOf(ctx, parent)?.optString("thread")?.takeIf(Inbox::validId) ?: parent
    }

    private fun threadOf(ctx: Context, id: String): JSONObject? =
        runCatching { JSONObject(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(REPLY_THREADS, null) ?: "{}") }
            .getOrNull()?.optJSONObject(id)

    @Synchronized private fun rememberThread(ctx: Context, id: String, thread: String, said: String) {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val kept = runCatching { JSONObject(p.getString(REPLY_THREADS, null) ?: "{}") }.getOrDefault(JSONObject())
        kept.remove(id)
        kept.put(id, JSONObject().put("thread", thread).put("said", said))
        while (kept.length() > 3 * MAX_REPLY_TITLES) kept.remove(kept.keys().next())
        p.edit().putString(REPLY_THREADS, kept.toString()).apply()
    }

    fun withThread(ctx: Context, reply: JSONObject): JSONObject {
        val note = reply.optString("note").takeIf(Inbox::validId) ?: return reply
        if (reply.has("thread")) return reply
        val known = threadOf(ctx, note)
        val parent = runCatching { JSONObject(Inbox.received(ctx, note).readText()).optString("parent") }.getOrDefault("")
        val thread = known?.optString("thread")?.takeIf(Inbox::validId) ?: threadFor(ctx, parent, note)
        val saidNow = reply.optString("said").trim()
        if (known == null || (saidNow.isNotEmpty() && known.optString("said").isBlank())) rememberThread(ctx, note, thread, saidNow)
        reply.put("thread", thread)
        known?.optString("said")?.takeIf { it.isNotBlank() }?.let { if (!reply.has("said")) reply.put("said", it) }
        if (!reply.has("who")) reply.put("who", "mullo")
        return reply
    }

    private fun titleOf(ctx: Context, id: String): String? =
        runCatching { JSONObject(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(REPLY_TITLES, null) ?: "{}") }
            .getOrNull()?.optString(id)?.ifBlank { null }

    private const val DELETES = "watch_deletes"
    private const val MAX_DELETES = 50
    private const val GONE = "watch_gone"
    private const val GONE_FOR_MS = 24 * 60 * 60 * 1000L

    fun deletedOnWatch(ctx: Context, id: String) {
        if (!Inbox.validId(id)) return
        rememberDelete(ctx, id)
        rememberGone(ctx, id)
        Inbox.release(ctx, id)
        Inbox.offer(ctx, id).delete()
        Inbox.part(ctx, id).delete()
        Log.i(TAG, "watch note $id: deleted on the watch")
        val req = OneTimeWorkRequestBuilder<WatchDeleteJob>()
            .setInputData(workDataOf("note" to id))
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, java.util.concurrent.TimeUnit.MINUTES)
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("watch-delete-$id", ExistingWorkPolicy.KEEP, req)
    }

    private fun deletesOf(ctx: Context): JSONArray =
        runCatching { JSONArray(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(DELETES, null) ?: "[]") }.getOrDefault(JSONArray())

    private fun saveDeletes(ctx: Context, ids: List<String>) =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(DELETES, JSONArray(ids.takeLast(MAX_DELETES)).toString()).apply()

    private fun deleteIds(ctx: Context): List<String> = deletesOf(ctx).let { a -> (0 until a.length()).map { a.optString(it) } }

    @Synchronized private fun rememberDelete(ctx: Context, id: String) = saveDeletes(ctx, deleteIds(ctx).filter { it != id } + id)

    @Synchronized private fun rememberGone(ctx: Context, id: String) {
        val now = System.currentTimeMillis()
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val kept = runCatching { JSONObject(p.getString(GONE, null) ?: "{}") }.getOrDefault(JSONObject())
        val fresh = JSONObject()
        kept.keys().forEach { k -> kept.optLong(k).takeIf { now - it < GONE_FOR_MS }?.let { fresh.put(k, it) } }
        fresh.put(id, now)
        p.edit().putString(GONE, fresh.toString()).apply()
    }

    fun isDeleted(ctx: Context, id: String): Boolean {
        if (id in deleteIds(ctx)) return true
        val at = runCatching { JSONObject(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(GONE, null) ?: "{}") }
            .getOrNull()?.optLong(id) ?: 0L
        return at > 0 && System.currentTimeMillis() - at < GONE_FOR_MS
    }

    fun handingOver(ctx: Context, id: String): Boolean {
        val l = lock(ctx, id)
        return l.exists() && System.currentTimeMillis() - l.lastModified() < STALE_MS
    }

    fun pendingDeletes(ctx: Context): JSONArray = deletesOf(ctx)

    @Synchronized fun deletesDone(ctx: Context, json: String) {
        val done = runCatching { JSONArray(json) }.getOrNull() ?: return
        val gone = (0 until done.length()).map { done.optString(it) }.toSet()
        saveDeletes(ctx, deleteIds(ctx).filter { it !in gone })
    }

    fun deleteFromAccount(ctx: Context, id: String): Boolean {
        val base = Bridge.watchUrl(ctx) ?: return true
        if (base != Bridge.PRO_URL || Cloud.isOwn(ctx)) return true
        val token = Cloud.accessToken(ctx) ?: return false
        val state = try {
            request(base, "/api/inbox/delete", token, "application/json", JSONObject().put("id", id).toString().toByteArray(Charsets.UTF_8), null)
                .optString("state")
        } catch (e: HttpError) {
            if (e.code >= 500 || e.code == 408 || e.code == 429) return false
            Log.i(TAG, "watch note $id: delete refused (${e.message}); Mullo open asks again")
            return true
        } catch (e: Exception) {
            Log.i(TAG, "watch note $id: delete not sent (${plain(e)})")
            return false
        }
        if (state == "deleted") deletesDone(ctx, JSONArray().put(id).toString())
        return state != "changed" && state != "failed"
    }

    fun forgetOnWatch(ctx: Context, note: String) {
        if (!Inbox.validId(note)) return
        Thread {
            val bytes = JSONObject().put("note", note).toString().toByteArray(Charsets.UTF_8)
            for (node in replyWatches(ctx)) {
                runCatching { Tasks.await(Wearable.getMessageClient(ctx).sendMessage(node, Inbox.PATH_FORGET, bytes)) }
            }
        }.start()
    }

    fun enqueueReply(ctx: Context, note: String) {
        if (!Inbox.validId(note)) return
        val req = OneTimeWorkRequestBuilder<WatchReplyJob>()
            .setInputData(workDataOf("note" to note))
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("watch-reply-$note", ExistingWorkPolicy.REPLACE, req)
    }

    fun deliverReply(ctx: Context, note: String): Boolean {
        if (!Inbox.validId(note)) return true
        val base = Bridge.watchUrl(ctx) ?: return true
        if (base != Bridge.PRO_URL || Cloud.isOwn(ctx)) return true
        val watches = replyWatches(ctx)
        if (watches.isEmpty()) return true
        val token = Cloud.accessToken(ctx) ?: return true
        val reply = try {
            request(base, "/api/effects/reply?id=$note", token, null, null, null).optJSONObject("reply")
        } catch (e: HttpError) {
            Log.i(TAG, "watch reply $note: refused (${e.message})")
            return true
        } catch (e: Exception) {
            Log.i(TAG, "watch reply $note: not read (${plain(e)})")
            return false
        } ?: return true
        val lines = reply.optJSONArray("lines")?.takeIf { it.length() > 0 } ?: return true
        val known = threadOf(ctx, note)
        sendReply(ctx, watches, JSONObject()
            .put("note", note).put("title", titleOf(ctx, note) ?: "Watch note")
            .put("kind", reply.optString("kind").ifBlank { "ready" })
            .put("lines", lines).put("at", System.currentTimeMillis())
            .put("thread", known?.optString("thread")?.ifBlank { null } ?: note)
            .apply { known?.optString("said")?.takeIf { it.isNotBlank() }?.let { put("said", it) } }
            .put("who", if (reply.optString("who") == "claude") "claude" else "mullo")
            .apply { reply.optJSONArray("asks")?.takeIf { it.length() > 0 }?.let { put("asks", it) } }
            .apply { reply.optString("full").takeIf { it.isNotBlank() }?.let { put("full", it.take(3000)) } })
        return true
    }

    const val WATCH_WAIT_S = 8L
    fun replyWatches(ctx: Context): List<String> = runCatching {
        Tasks.await(Wearable.getCapabilityClient(ctx).getCapability(CAP_REPLIES, CapabilityClient.FILTER_REACHABLE), WATCH_WAIT_S, TimeUnit.SECONDS)
            .nodes.map { it.id }
    }.getOrDefault(emptyList())

    fun sendReply(ctx: Context, watches: List<String>, reply: JSONObject): Boolean {
        if (isDeleted(ctx, reply.optString("note"))) return false
        val bytes = reply.toString().toByteArray(Charsets.UTF_8)
        var any = false
        for (node in watches) {
            runCatching { Tasks.await(Wearable.getMessageClient(ctx).sendMessage(node, Inbox.PATH_REPLY, bytes), WATCH_WAIT_S, TimeUnit.SECONDS) }
                .onSuccess { any = true }
                .onFailure { Log.i(TAG, "reply not sent to a watch (${plain(it)})") }
        }
        if (any) keepOffWatch(ctx, reply.optString("note"))
        return any
    }

    fun keepOffWatch(ctx: Context, note: String) {
        val noteId = note.takeIf(Push::validId) ?: return
        val slot = (noteId.hashCode() and 0xFFF) + 100
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val shown = runCatching { nm.activeNotifications.firstOrNull { it.id == slot } }.getOrNull() ?: return
        val n = shown.notification
        if (n.flags and Notification.FLAG_LOCAL_ONLY != 0) return
        nm.createNotificationChannel(NotificationChannel(CHANNEL_QUIET, "From your watch, answered there", NotificationManager.IMPORTANCE_LOW))
        val again = Notification.Builder.recoverBuilder(ctx, n).setChannelId(CHANNEL_QUIET).setLocalOnly(true).setOnlyAlertOnce(true).build()
        runCatching { nm.cancel(slot); nm.notify(slot, again) }
    }

    private fun release(ctx: Context, base: String, jobId: String, keys: OwnKeys) {
        runCatching { request(base, "/api/transcribe/jobs/$jobId", bearer(ctx, base), null, null, keys, "DELETE") }
            .onFailure { Log.i(TAG, "job $jobId: \"got it\" not sent (${plain(it)}); the server forgets it within the hour") }
    }

    private fun collect(ctx: Context, id: String, base: String, jobId: String, keys: OwnKeys): JSONObject? {
        val until = System.currentTimeMillis() + COLLECT_FOR_MS
        while (System.currentTimeMillis() < until) {
            Thread.sleep(POLL_MS)
            lock(ctx, id).writeText(System.currentTimeMillis().toString())
            val status = try {
                request(base, "/api/transcribe/jobs/$jobId", bearer(ctx, base), null, null, keys)
            } catch (e: HttpError) {
                if (e.code == 404) return null
                if (e.code >= 500) continue
                throw e
            } catch (e: java.io.IOException) {
                continue
            }
            when (status.optString("state")) {
                "done" -> status.optJSONObject("result")?.takeIf { it.has("segments") }?.let { return it }
                "failed" -> { job(ctx, id).delete(); throw JobFailed(status.optString("error", "transcription failed"), status.optString("code")) }
            }
        }
        throw IllegalStateException("still transcribing; collected on the next try")
    }

    private fun post(base: String, path: String, key: String?, type: String, body: ByteArray, keys: OwnKeys? = null) =
        request(base, path, key, type, body, keys)

    private fun request(base: String, path: String, key: String?, type: String?, body: ByteArray?, keys: OwnKeys?,
                        method: String? = null): JSONObject {
        val conn = URL(base + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method ?: if (body != null) "POST" else "GET"
            conn.connectTimeout = 20_000
            conn.readTimeout = 8 * 60_000
            if (key != null) conn.setRequestProperty("Authorization", "Bearer $key")
            keys?.thinking?.let { conn.setRequestProperty("X-Mullo-Own-Key", it) }
            keys?.transcription?.let { conn.setRequestProperty("X-Mullo-Own-Stt-Key", it) }
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", type)
                conn.outputStream.use { it.write(body) }
            }
            val code = conn.responseCode
            val text = (if (code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (code !in 200..299) {
                val said = runCatching { JSONObject(text) }.getOrNull()
                throw HttpError(code, path, said?.optString("code")?.takeIf(REASON::matches),
                    said?.optString("error")?.takeIf { it.isNotBlank() }?.take(600))
            }
            return if (text.isBlank()) JSONObject() else JSONObject(text)

        } finally {
            conn.disconnect()
        }
    }

    fun notify(ctx: Context, title: String, text: String, note: String? = null, localOnly: Boolean = false, quiet: Boolean = false) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "From your watch", NotificationManager.IMPORTANCE_DEFAULT))
        if (quiet) nm.createNotificationChannel(NotificationChannel(CHANNEL_QUIET, "From your watch, answered there", NotificationManager.IMPORTANCE_LOW).apply {
            description = "A watch note whose reply is already on your watch"
        })
        val noteId = note?.takeIf(Push::validId)
        val intent = Intent(ctx, MainActivity::class.java)
        if (noteId != null) {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .setAction(Push.ACTION_OPEN_NOTE).setData(Uri.parse("mullo-note://open/$noteId")).putExtra(Push.EXTRA_NOTE, noteId)
        }
        val slot = noteId?.let { (it.hashCode() and 0xFFF) + 100 }
        val open = PendingIntent.getActivity(
            ctx, slot ?: 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val n = Notification.Builder(ctx, if (quiet) CHANNEL_QUIET else CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title.take(120))
            .setContentText(text.take(200))
            .setStyle(Notification.BigTextStyle().bigText(text.take(600)))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setLocalOnly(localOnly)
            .build()
        runCatching { nm.notify(slot ?: NOTIFY_ID, n) }
    }

    fun foregroundInfo(ctx: Context): ForegroundInfo {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "From your watch", NotificationManager.IMPORTANCE_DEFAULT))
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Transcribing your watch note")
            .build()
        return if (Build.VERSION.SDK_INT >= 29) ForegroundInfo(NOTIFY_ID + 1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else ForegroundInfo(NOTIFY_ID + 1, n)
    }
}

class WatchAiJob(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        val id = inputData.getString("id") ?: return Result.success()
        if (!Inbox.validId(id)) return Result.success()
        if (WatchAi.run(applicationContext, id)) return Result.success()
        val since = inputData.getLong("since", 0L)
        val stillTrying = since > 0 && System.currentTimeMillis() - since < WatchAi.RETRY_FOR_MS
        if (runAttemptCount < 2 || stillTrying) return Result.retry()
        WatchAi.notify(applicationContext, "Recording from your watch", "Open Mullo to transcribe it.", id)
        return Result.success()
    }

    override fun getForegroundInfo(): ForegroundInfo = WatchAi.foregroundInfo(applicationContext)
}

class WatchDeleteJob(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        val note = inputData.getString("note") ?: return Result.success()
        if (WatchAi.handingOver(applicationContext, note)) return if (runAttemptCount < 8) Result.retry() else Result.success()
        if (WatchAi.deleteFromAccount(applicationContext, note)) return Result.success()
        return if (runAttemptCount < 5) Result.retry() else Result.success()
    }
}

class WatchReplyJob(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        val note = inputData.getString("note") ?: return Result.success()
        if (WatchAi.deliverReply(applicationContext, note)) return Result.success()
        return if (runAttemptCount < 2) Result.retry() else Result.success()
    }

    override fun getForegroundInfo(): ForegroundInfo = WatchAi.foregroundInfo(applicationContext)
}

object Silence {
    private const val WINDOW_MS = 50
    private const val ABOVE_FLOOR_DB = 12.0
    private const val MIN_LOUD_DB = -55.0
    private const val MIN_SPEECH_MS = 400
    private const val JOIN_MS = 1000
    private const val DECODE_LIMIT_MS = 120_000L
    private const val WATCH_START_MS = 400
    private const val WATCH_END_MS = 300

    private fun unsure() = JSONObject().put("speech", true).put("checked", false)

    fun check(file: File): JSONObject {
        return runCatching { decodeLevels(file)?.let { judge(it, WATCH_START_MS, WATCH_END_MS) } ?: unsure() }
            .getOrElse { unsure() }
    }

    fun judge(levels: List<Double>, skipStartMs: Int = 0, skipEndMs: Int = 0): JSONObject {
        if (levels.isEmpty()) return JSONObject().put("speech", false).put("checked", true).put("speechMs", 0)
            .put("audioMs", 0).put("ranges", JSONArray())
        val sorted = levels.sorted()
        val floor = sorted[(sorted.size * 0.1).toInt()]
        val peak = sorted.last()
        val ranges = JSONArray()
        var start = -1
        var end = -1
        val countTo = levels.size * WINDOW_MS - skipEndMs
        var loud = 0
        levels.forEachIndexed { i, l ->
            if (l < MIN_LOUD_DB || l < floor + ABOVE_FLOOR_DB) return@forEachIndexed
            val at = i * WINDOW_MS
            if (at >= skipStartMs && at + WINDOW_MS <= countTo) loud += 1
            if (start >= 0 && at - end < JOIN_MS) end = at + WINDOW_MS
            else {
                if (start >= 0) ranges.put(JSONArray().put(start).put(end))
                start = at
                end = at + WINDOW_MS
            }
        }
        if (start >= 0) ranges.put(JSONArray().put(start).put(end))
        val speechMs = loud * WINDOW_MS
        fun r(x: Double): Any = if (x.isFinite()) Math.round(x * 10) / 10.0 else JSONObject.NULL
        return JSONObject().put("speech", speechMs >= MIN_SPEECH_MS).put("checked", true)
            .put("speechMs", speechMs).put("floorDb", r(floor)).put("peakDb", r(peak))
            .put("audioMs", levels.size * WINDOW_MS).put("ranges", ranges)
    }

    private fun decodeLevels(file: File): List<Double>? {
        val ex = MediaExtractor()
        try {
            ex.setDataSource(file.path)
            val track = (0 until ex.trackCount).firstOrNull {
                ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: return null
            ex.selectTrack(track)
            val format = ex.getTrackFormat(track)
            val codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
            codec.configure(format, null, null, 0)
            codec.start()
            var rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            val levels = ArrayList<Double>()
            var sum = 0.0
            var count = 0
            var window = rate * WINDOW_MS / 1000
            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var outputDone = false
            val deadline = System.currentTimeMillis() + DECODE_LIMIT_MS
            try {
                while (!outputDone && System.currentTimeMillis() < deadline) {
                    if (!inputDone) {
                        val i = codec.dequeueInputBuffer(10_000)
                        if (i >= 0) {
                            val n = ex.readSampleData(codec.getInputBuffer(i)!!, 0)
                            if (n < 0) {
                                codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                                inputDone = true
                            } else {
                                codec.queueInputBuffer(i, 0, n, ex.sampleTime, 0)
                                ex.advance()
                            }
                        }
                    }
                    val o = codec.dequeueOutputBuffer(info, 10_000)
                    if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        rate = codec.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                        channels = codec.outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                        window = rate * WINDOW_MS / 1000
                    } else if (o >= 0) {
                        val buf = codec.getOutputBuffer(o)!!.order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
                        val frames = buf.remaining() / channels
                        for (f in 0 until frames) {
                            val s = buf.get(f * channels) / 32768.0
                            sum += s * s
                            count += 1
                            if (count == window) {
                                val rms = sqrt(sum / count)
                                levels.add(if (rms > 0) 20 * log10(rms) else Double.NEGATIVE_INFINITY)
                                sum = 0.0
                                count = 0
                            }
                        }
                        codec.releaseOutputBuffer(o, false)
                        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                    }
                }
            } finally {
                codec.stop()
                codec.release()
            }
            return if (outputDone) levels else null
        } finally {
            ex.release()
        }
    }
}
