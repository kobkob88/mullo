package app.mullo.phone

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URLEncoder
import java.time.Instant
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

object AccountChanged {
    private const val TAG = "Mullo"
    private const val MAX_IDS = 40
    private const val MOST = 200
    private const val PENDING = "account_changed_ids"
    private const val MARK = "account_changed_mark"
    private val lock = Any()

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("mullo", Context.MODE_PRIVATE)
    private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")
    private val DAY = Regex("^\\d{4}-\\d{2}-\\d{2}$")
    private val HHMM = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")
    private val AT = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm")
    private const val DRAFT = "Draft ready: "
    private val OPEN = setOf("open", "in_progress")

    data class TaskNow(val id: String, val label: String, val open: Boolean, val day: String?, val time: String?, val repeats: Boolean, val note: String?)

    fun ids(csv: String?): List<String> = csv.orEmpty().split(',').map { it.trim() }.filter { ID.matches(it) }.distinct().take(MAX_IDS)

    fun enqueue(ctx: Context, tasks: List<String>, notes: List<String>) {
        if (tasks.isEmpty() && notes.isEmpty()) return
        hold(ctx, tasks, notes)
        val req = OneTimeWorkRequestBuilder<AccountChangedJob>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("account-changed", ExistingWorkPolicy.APPEND_OR_REPLACE, req)
    }

    private fun hold(ctx: Context, tasks: List<String>, notes: List<String>) = synchronized(lock) {
        val had = pending(ctx)
        val all = JSONObject().put("tasks", (tasks + had.first).distinct().take(MAX_IDS).joinToString(","))
            .put("notes", (notes + had.second).distinct().take(MAX_IDS).joinToString(","))
        prefs(ctx).edit().putString(PENDING, all.toString()).commit()
    }

    private fun pending(ctx: Context): Pair<List<String>, List<String>> {
        val o = runCatching { JSONObject(prefs(ctx).getString(PENDING, null) ?: "{}") }.getOrDefault(JSONObject())
        return ids(o.optString("tasks")) to ids(o.optString("notes"))
    }

    fun run(ctx: Context): Boolean {
        val (tasks, notes) = synchronized(lock) { pending(ctx).also { prefs(ctx).edit().remove(PENDING).commit() } }
        if (tasks.isEmpty() && notes.isEmpty()) return true
        if (Cloud.isOwn(ctx)) return true
        val token = Cloud.accessToken(ctx) ?: return true
        try {
            val mark = prefs(ctx).getString(MARK, null) ?: Instant.now().minusSeconds(86_400).truncatedTo(ChronoUnit.SECONDS).toString()
            val either = mutableListOf("updated_at.gte.\"$mark\"")
            if (tasks.isNotEmpty()) either += "id.in.(${tasks.joinToString(",")})"
            if (notes.isNotEmpty()) either += "recording_id.in.(${notes.joinToString(",")})"
            val rows = get(token, "action_items?select=id,label,status,due_date,extra,recording_id,updated_at&limit=200", "or" to "(${either.joinToString(",")})", "order" to "updated_at.desc")
            val gone = get(token, "activity?select=record_id,received_at&limit=200", "action" to "eq.delete", "table" to "eq.action_items", "received_at" to "gte.$mark", "order" to "received_at.desc")
            val now = mutableMapOf<String, TaskNow?>()
            for (r in gone) now[r.optString("record_id")] = null
            if (rows.size < MOST) for (id in tasks) now[id] = null
            for (r in rows) now[r.optString("id")] = taskOf(r)
            val named = now.values.mapNotNull { t -> t?.note?.takeIf { t.open && t.day != null && t.time != null } }.distinct().take(80)
            val titles = mutableMapOf<String, String>()
            if (named.isNotEmpty()) for (r in get(token, "recordings?select=id,title&limit=200", "id" to "in.(${named.joinToString(",")})")) titles[r.optString("id")] = r.optString("title")
            val waiting = Reminders.waitingTasks(ctx)
            now.entries.removeAll { it.value?.open == true && it.key in waiting }
            apply(ctx, now, titles)
            val newest = listOfNotNull(mark, rows.firstOrNull()?.optString("updated_at"), gone.firstOrNull()?.optString("received_at")).maxByOrNull { it.take(19) }
            prefs(ctx).edit().putString(MARK, newest).apply()
            Log.i(TAG, "account changed: ${now.size} to-do(s)")
            return true
        } catch (e: Exception) {
            hold(ctx, tasks, notes)
            Log.i(TAG, "account changed: not read (${e.javaClass.simpleName})")
            return false
        }
    }

    private fun apply(ctx: Context, now: Map<String, TaskNow?>, titles: Map<String, String>) {
        val nowKey = LocalDateTime.now().format(AT)
        Reminders.patch(ctx) { items -> patchReminders(items, now, titles, nowKey) }
        Morning.patch(ctx) { tasks -> patchMorning(tasks, now) }
        val gone = now.filterValues { it == null || !it.open }.keys
        if (gone.isNotEmpty()) { Evening.dropTasks(ctx, gone); Afternoon.dropTasks(ctx, gone) }
    }

    fun taskOf(r: JSONObject): TaskNow {
        val extra = r.optJSONObject("extra")
        val day = r.optString("due_date").takeIf { !r.isNull("due_date") && DAY.matches(it) }
        val time = extra?.optString("due_time")?.takeIf { extra.has("due_time") && !extra.isNull("due_time") && HHMM.matches(it) }
        val repeats = extra?.has("repeat") == true && !extra.isNull("repeat")
        val note = r.optString("recording_id").takeIf { !r.isNull("recording_id") && ID.matches(it) }
        return TaskNow(r.optString("id"), r.optString("label"), r.optString("status") in OPEN, day, time, repeats, note)
    }

    private fun textFor(old: String?, label: String): String =
        ((if (old?.startsWith(DRAFT) == true) DRAFT else "") + label.ifBlank { "A task is due" }).take(300)

    fun patchReminders(items: List<JSONObject>, now: Map<String, TaskNow?>, titles: Map<String, String>, nowKey: String): List<JSONObject> {
        val out = mutableListOf<JSONObject>()
        val seen = mutableSetOf<String>()
        for (item in items) {
            val id = item.optString("id")
            val task = id.substringBefore('@')
            if (!now.containsKey(task) || item.has("early")) { out += item; continue }
            seen += task
            val t = now[task] ?: continue
            if (!t.open) continue
            val from = t.note?.let { titles[it] }?.take(200)
            val copy = JSONObject(item.toString()).put("text", textFor(item.optString("text"), t.label))
            if (from != null) copy.put("from", from)
            if (!t.repeats) {
                if (t.day == null || t.time == null) continue
                val at = "${t.day}T${t.time}"
                if (at < nowKey) continue
                copy.put("at", at)
            }
            out += copy
        }
        for ((id, t) in now) {
            if (t == null || id in seen || !t.open || t.repeats || t.day == null || t.time == null) continue
            val at = "${t.day}T${t.time}"
            if (at < nowKey) continue
            out += JSONObject().put("id", id).put("at", at).put("text", textFor(null, t.label).take(300))
                .put("from", t.note?.let { titles[it] }?.take(200) ?: JSONObject.NULL)
        }
        return out.sortedBy { it.optString("at") }
    }

    fun patchMorning(tasks: List<JSONObject>, now: Map<String, TaskNow?>): List<JSONObject> {
        val out = mutableListOf<JSONObject>()
        val seen = mutableSetOf<String>()
        for (task in tasks) {
            val id = task.optString("id")
            if (!now.containsKey(id)) { out += task; continue }
            seen += id
            val t = now[id] ?: continue
            if (!t.open || t.day == null || t.label.isBlank()) continue
            out += JSONObject(task.toString()).put("text", t.label.trim().take(120)).put("day", t.day).put("time", t.time ?: JSONObject.NULL)
        }
        for ((id, t) in now) {
            if (t == null || id in seen || !t.open || t.day == null || t.label.isBlank()) continue
            out += JSONObject().put("id", id).put("text", t.label.trim().take(120)).put("day", t.day).put("time", t.time ?: JSONObject.NULL)
        }
        return out.sortedBy { "${it.optString("day")}T${if (it.isNull("time")) "99:99" else it.optString("time")}" }
    }

    private fun get(token: String, path: String, vararg query: Pair<String, String>): List<JSONObject> {
        val q = query.joinToString("&") { (k, v) -> "$k=${enc(v)}" }
        val conn = java.net.URL("${Cloud.URL}/rest/v1/$path&$q").openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 15_000
            conn.readTimeout = 15_000
            conn.setRequestProperty("apikey", Cloud.PUBLISHABLE_KEY)
            conn.setRequestProperty("Authorization", "Bearer $token")
            conn.setRequestProperty("Accept", "application/json")
            if (conn.responseCode !in 200..299) throw IllegalStateException("status ${conn.responseCode}")
            val a = JSONArray(conn.inputStream.bufferedReader().use { it.readText() })
            return (0 until a.length()).mapNotNull { a.optJSONObject(it) }
        } finally {
            conn.disconnect()
        }
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
}

class AccountChangedJob(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        if (AccountChanged.run(applicationContext)) return Result.success()
        return if (runAttemptCount < 2) Result.retry() else Result.success()
    }

    override fun getForegroundInfo(): ForegroundInfo = WatchAi.foregroundInfo(applicationContext)
}
