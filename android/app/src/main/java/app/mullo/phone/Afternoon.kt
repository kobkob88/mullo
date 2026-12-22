package app.mullo.phone

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId

object Afternoon {
    private const val PREFS = "mullo"
    private const val KEY = "afternoon"
    private const val ANSWERS = "nudge_answers"
    private const val CHANNEL = "afternoon"
    private const val NOTIFY_ID = 50
    private const val MAX = 20
    private const val WINDOW_MS = 10 * 60_000L
    const val ACTION_AFTERNOON = "app.mullo.phone.AFTERNOON"
    const val ACTION_OPEN = "app.mullo.phone.OPEN_WAITING"
    const val HASH = "#/ai/waiting"
    const val PATH_NUDGE = "/mullo/nudge"
    const val PATH_ANSWER = "/mullo/answer"
    private val ANSWERS_OK = setOf("received", "not_yet", "follow_up", "stop")
    private val HHMM = Regex("([01]\\d|2[0-3]):[0-5]\\d")
    private val DAY = Regex("\\d{4}-\\d{2}-\\d{2}")
    private val WORDS = listOf("yes", "no", "yesSaid", "noSaid", "noLast")
    private const val OWN_MAX = 3
    private val lock = Any()

    fun opens(intent: Intent?) = intent?.action == ACTION_OPEN
    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun save(ctx: Context, raw: JSONObject?) {
        val at = raw?.optString("at")?.takeIf { HHMM.matches(it) }
        synchronized(lock) {
            if (at == null) prefs(ctx).edit().remove(KEY).apply()
            else prefs(ctx).edit().putString(KEY, JSONObject().put("at", at).put("items", clean(raw.optJSONArray("items"))).toString()).apply()
        }
        schedule(ctx)
    }

    fun clean(a: JSONArray?): JSONArray {
        val out = JSONArray()
        if (a == null) return out
        for (i in 0 until minOf(a.length(), MAX)) {
            val x = a.optJSONObject(i) ?: continue
            val task = x.optString("task").takeIf(Reminders::validId) ?: continue
            val due = x.optString("due").takeIf { DAY.matches(it) } ?: continue
            val item = JSONObject().put("task", task).put("due", due)
                .put("title", x.optString("title").take(120))
                .put("today", x.optString("today").take(200))
                .put("late", x.optString("late").take(200))
                .put("third", x.optBoolean("third"))
            x.optString("next").takeIf { DAY.matches(it) }?.let { item.put("next", it) }
            x.optString("until").takeIf { DAY.matches(it) }?.let { item.put("until", it) }
            if (x.optBoolean("own")) item.put("own", true)
            for (w in WORDS) x.optString(w).take(40).takeIf { it.isNotBlank() }?.let { item.put(w, it) }
            out.put(item)
        }
        return out
    }

    fun dueOn(items: JSONArray, today: LocalDate): List<JSONObject> {
        val key = today.toString()
        val out = mutableListOf<JSONObject>()
        var own = 0
        for (i in 0 until items.length()) {
            val x = items.optJSONObject(i) ?: continue
            if (x.optString("due") > key) continue
            val next = x.optString("next")
            if (next.isNotEmpty() && next > key) continue
            val until = x.optString("until")
            if (until.isNotEmpty() && until < key) continue
            if (x.optBoolean("own") && ++own > OWN_MAX) continue
            val item = JSONObject(x.toString())
            if (until == key && x.has("noLast")) item.put("noSaid", x.optString("noLast"))
            out += item.put("text", if (x.optString("due") == key) x.optString("today") else x.optString("late"))
        }
        return out
    }

    fun linesFor(due: List<JSONObject>): Pair<String, String>? = when (due.size) {
        0 -> null
        1 -> due[0].optString("title").ifBlank { "Mullo" } to due[0].optString("text")
        else -> "${due.size} quick questions" to due.joinToString("\n", transform = ::questionOf)
    }

    private fun questionOf(x: JSONObject): String = if (x.optBoolean("own")) x.optString("title") else x.optString("text")

    private fun forWatch(x: JSONObject): JSONObject {
        val o = JSONObject().put("task", x.optString("task")).put("title", x.optString("title"))
            .put("text", x.optString("text")).put("third", x.optBoolean("third"))
        if (x.optBoolean("own")) o.put("own", true)
        for (w in WORDS) if (w != "noLast" && x.has(w)) o.put(w, x.optString(w))
        return o
    }

    private fun kept(ctx: Context): JSONObject? = runCatching { prefs(ctx).getString(KEY, null)?.let(::JSONObject) }.getOrNull()

    fun dropTasks(ctx: Context, gone: Set<String>) {
        synchronized(lock) {
            val m = kept(ctx) ?: return
            val items = m.optJSONArray("items") ?: return
            val left = JSONArray()
            for (i in 0 until items.length()) items.optJSONObject(i)?.let { if (it.optString("task") !in gone) left.put(it) }
            prefs(ctx).edit().putString(KEY, m.put("items", left).toString()).apply()
        }
    }

    fun schedule(ctx: Context) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val pi = alarm(ctx)
        val at = kept(ctx)?.optString("at")?.takeIf { HHMM.matches(it) }
        if (at == null) { am.cancel(pi); return }
        val now = LocalDateTime.now()
        val next = now.toLocalDate().atTime(LocalTime.parse(at)).let { if (it.isAfter(now)) it else it.plusDays(1) }
        val millis = next.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
        if (Reminders.exactAllowed(ctx)) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, millis, pi)
        else am.setWindow(AlarmManager.RTC_WAKEUP, millis, WINDOW_MS, pi)
    }

    private fun alarm(ctx: Context) = PendingIntent.getBroadcast(
        ctx, 2,
        Intent(ctx, ReminderReceiver::class.java).setAction(ACTION_AFTERNOON).setData(Uri.parse("mullo-reminder://afternoon")),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    fun fire(ctx: Context) {
        try {
            val m = kept(ctx) ?: return
            val due = dueOn(m.optJSONArray("items") ?: JSONArray(), LocalDate.now())
            val (title, text) = linesFor(due) ?: return
            val watches = WatchAi.replyWatches(ctx)
            val nudge = JSONObject().put("id", "nudge-${LocalDate.now()}").put("at", System.currentTimeMillis())
                .put("items", JSONArray(due.map(::forWatch)))
            val onWatch = watches.isNotEmpty() && sendToWatch(ctx, watches, nudge)
            notifyPhone(ctx, title, text, due.size, localOnly = onWatch)
        } finally {
            schedule(ctx)
        }
    }

    private fun sendToWatch(ctx: Context, watches: List<String>, nudge: JSONObject): Boolean {
        val bytes = nudge.toString().toByteArray(Charsets.UTF_8)
        var any = false
        for (node in watches) {
            runCatching { com.google.android.gms.tasks.Tasks.await(com.google.android.gms.wearable.Wearable.getMessageClient(ctx).sendMessage(node, PATH_NUDGE, bytes)) }
                .onSuccess { any = true }
        }
        return any
    }

    private fun notifyPhone(ctx: Context, title: String, text: String, n: Int, localOnly: Boolean) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Afternoon check", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Today's to-dos and what others said they'd send you, once each afternoon"
        })
        val open = PendingIntent.getActivity(
            ctx, NOTIFY_ID,
            Intent(ctx, MainActivity::class.java).setAction(ACTION_OPEN).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val counts = if (n == 1) "1 quick question" else "$n quick questions"
        val note = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text.lineSequence().first())
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setLocalOnly(localOnly)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_notification).setContentTitle(counts).build())
            .build()
        runCatching { nm.notify(NOTIFY_ID, note) }
    }

    fun answered(ctx: Context, json: JSONObject) {
        if (json.has("ask")) { askAnswered(ctx, json); return }
        val task = json.optString("task").takeIf(Reminders::validId) ?: return
        val answer = json.optString("answer").takeIf { it in ANSWERS_OK } ?: return
        synchronized(lock) {
            val list = runCatching { JSONArray(prefs(ctx).getString(ANSWERS, "[]")) }.getOrDefault(JSONArray())
            if (list.length() < 100) list.put(JSONObject().put("key", "$task@${System.currentTimeMillis()}").put("task", task).put("answer", answer))
            val m = kept(ctx)
            val items = m?.optJSONArray("items")
            if (m != null && items != null) {
                val left = JSONArray()
                for (i in 0 until items.length()) {
                    val x = items.optJSONObject(i) ?: continue
                    if (x.optString("task") != task) { left.put(x); continue }
                    if (answer == "not_yet") left.put(x.put("next", LocalDate.now().plusDays(1).toString()))
                }
                m.put("items", left)
                prefs(ctx).edit().putString(KEY, m.toString()).putString(ANSWERS, list.toString()).commit()
            } else prefs(ctx).edit().putString(ANSWERS, list.toString()).commit()
        }
        runCatching { ctx.getSystemService(NotificationManager::class.java).cancel(NOTIFY_ID) }
        MainActivity.onReminderTap?.invoke()
    }

    private val ASK = Regex("[cru]:[A-Za-z0-9_-]{1,64}")
    private fun askAnswered(ctx: Context, json: JSONObject) {
        val note = json.optString("note").takeIf(Inbox::validId) ?: return
        val ask = json.optString("ask").takeIf { ASK.matches(it) } ?: return
        val answer = json.optString("answer").takeIf { it == "yes" || it == "no" } ?: return
        synchronized(lock) {
            val list = runCatching { JSONArray(prefs(ctx).getString(ANSWERS, "[]")) }.getOrDefault(JSONArray())
            if (list.length() < 100) list.put(JSONObject().put("key", "$note:$ask@${System.currentTimeMillis()}").put("note", note).put("ask", ask).put("answer", answer))
            prefs(ctx).edit().putString(ANSWERS, list.toString()).commit()
        }
        MainActivity.onReminderTap?.invoke()
    }

    fun answers(ctx: Context): String = synchronized(lock) { prefs(ctx).getString(ANSWERS, "[]") ?: "[]" }

    fun answersDone(ctx: Context, json: String) = synchronized(lock) {
        val keys = runCatching { JSONArray(json) }.getOrNull()?.let { a -> (0 until a.length()).map { a.optString(it) }.toSet() } ?: return@synchronized
        val list = runCatching { JSONArray(prefs(ctx).getString(ANSWERS, "[]")) }.getOrDefault(JSONArray())
        val left = JSONArray()
        for (i in 0 until list.length()) list.optJSONObject(i)?.let { if (it.optString("key") !in keys) left.put(it) }
        prefs(ctx).edit().putString(ANSWERS, left.toString()).apply()
    }
}
