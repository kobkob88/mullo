package app.mullo.phone

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

object Morning {
    private const val PREFS = "mullo"
    private const val KEY = "morning"
    private const val CHANNEL = "morning"
    private const val NOTIFY_ID = 48
    private const val TAG = "Mullo"
    private const val MAX = 100
    private const val NAMES = 3
    private const val WINDOW_MS = 10 * 60_000L
    const val ACTION_MORNING = "app.mullo.phone.MORNING"
    const val ACTION_OPEN = "app.mullo.phone.OPEN_MORNING"
    const val HASH = "#/ai/morning"
    private val MORNING_NOTE = Regex("morning-\\d{4}-\\d{2}-\\d{2}")

    fun isMorningNote(id: String) = MORNING_NOTE.matches(id)
    fun opens(intent: Intent?) = intent?.action == ACTION_OPEN
    private val HHMM = Regex("([01]\\d|2[0-3]):[0-5]\\d")
    private val DAY = Regex("\\d{4}-\\d{2}-\\d{2}")
    private val lock = Any()

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun save(ctx: Context, raw: JSONObject?, pending: Map<String, JSONObject> = emptyMap()) {
        val at = raw?.optString("at")?.takeIf { HHMM.matches(it) }
        synchronized(lock) {
            if (at == null) prefs(ctx).edit().remove(KEY).apply()
            else {
                val clean = JSONArray()
                val a = raw.optJSONArray("tasks") ?: JSONArray()
                for (i in 0 until minOf(a.length(), MAX)) {
                    val t = a.optJSONObject(i) ?: continue
                    val day = t.optString("day").takeIf { DAY.matches(it) && runCatching { LocalDate.parse(it) }.isSuccess } ?: continue
                    val text = t.optString("text").trim().take(120)
                    if (text.isEmpty()) continue
                    val time = if (t.isNull("time")) null else t.optString("time").takeIf { HHMM.matches(it) }
                    val id = t.optString("id").takeIf(Reminders::validId)
                    var task: JSONObject? = JSONObject().put("text", text).put("day", day).put("time", time ?: JSONObject.NULL)
                    if (id != null) {
                        task!!.put("id", id)
                        for (tap in pending.values) task = task?.let { afterTap(it, tap) }
                    }
                    task?.let { clean.put(it) }
                }
                prefs(ctx).edit().putString(KEY, JSONObject().put("at", at).put("tasks", clean).toString()).apply()
            }
        }
        schedule(ctx)
    }

    fun tapped(ctx: Context, tap: JSONObject) {
        synchronized(lock) {
            val m = kept(ctx) ?: return
            val tasks = m.optJSONArray("tasks") ?: return
            val left = JSONArray()
            for (i in 0 until tasks.length()) tasks.optJSONObject(i)?.let { t -> afterTap(t, tap)?.let { left.put(it) } }
            prefs(ctx).edit().putString(KEY, m.put("tasks", left).toString()).apply()
        }
    }

    fun patch(ctx: Context, change: (List<JSONObject>) -> List<JSONObject>) {
        synchronized(lock) {
            val m = kept(ctx) ?: return
            val tasks = m.optJSONArray("tasks") ?: JSONArray()
            val next = JSONArray()
            change((0 until tasks.length()).mapNotNull { tasks.optJSONObject(it) }).take(MAX).forEach { next.put(it) }
            prefs(ctx).edit().putString(KEY, m.put("tasks", next).toString()).apply()
        }
    }

    fun afterTap(task: JSONObject, tap: JSONObject): JSONObject? {
        val tapId = tap.optString("id")
        val base = tapId.substringBefore('@')
        if (base.isEmpty() || task.optString("id") != base) return task
        val act = tap.optString("act")
        if (act == "done") return null
        val date = tap.optString("date")
        val time = tap.optString("time")
        if (act != "snooze" || '@' in tapId || !DAY.matches(date) || !HHMM.matches(time)) return task
        return JSONObject(task.toString()).put("day", date).put("time", time)
    }

    private fun kept(ctx: Context): JSONObject? =
        runCatching { prefs(ctx).getString(KEY, null)?.let(::JSONObject) }.getOrNull()

    fun schedule(ctx: Context) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val pi = alarm(ctx)
        val at = kept(ctx)?.optString("at")?.takeIf { HHMM.matches(it) }
        if (at == null) { am.cancel(pi); return }
        val time = LocalTime.parse(at)
        val now = LocalDateTime.now()
        val next = now.toLocalDate().atTime(time).let { if (it.isAfter(now)) it else it.plusDays(1) }
        val millis = next.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
        if (Reminders.exactAllowed(ctx)) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, millis, pi)
        else am.setWindow(AlarmManager.RTC_WAKEUP, millis, WINDOW_MS, pi)
    }

    private fun alarm(ctx: Context) = PendingIntent.getBroadcast(
        ctx, 0,
        Intent(ctx, ReminderReceiver::class.java).setAction(ACTION_MORNING).setData(Uri.parse("mullo-reminder://morning")),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    fun countsFor(tasks: JSONArray, today: LocalDate): String? {
        val todayKey = today.toString()
        var due = 0
        var late = 0
        for (i in 0 until tasks.length()) {
            val day = tasks.optJSONObject(i)?.optString("day") ?: continue
            if (day == todayKey) due++ else if (day.isNotEmpty() && day < todayKey) late++
        }
        if (due == 0 && late == 0) return null
        return listOfNotNull(if (due > 0) "$due today" else null, if (late > 0) "$late overdue" else null).joinToString(" · ")
    }

    fun linesFor(tasks: JSONArray, today: LocalDate): List<String>? {
        val todayKey = today.toString()
        val due = mutableListOf<JSONObject>()
        val late = mutableListOf<JSONObject>()
        for (i in 0 until tasks.length()) {
            val t = tasks.optJSONObject(i) ?: continue
            val day = t.optString("day")
            if (day == todayKey) due += t else if (day.isNotEmpty() && day < todayKey) late += t
        }
        if (due.isEmpty() && late.isEmpty()) return null
        val timeOf = { t: JSONObject -> if (t.isNull("time")) "99:99" else t.optString("time") }
        val lines = mutableListOf<String>()
        if (due.isNotEmpty()) lines += "${due.size} today: " + names(due.sortedBy(timeOf), withTime = true)
        if (late.isNotEmpty()) lines += "${late.size} overdue: " + names(late.sortedBy { it.optString("day") }, withTime = false)
        return lines
    }

    fun clock(hhmm: String): String =
        runCatching { LocalTime.parse(hhmm).format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)) }.getOrDefault(hhmm)

    private fun names(tasks: List<JSONObject>, withTime: Boolean): String {
        val shown = tasks.take(NAMES).joinToString(", ") { t ->
            val time = if (withTime && !t.isNull("time")) " (${clock(t.optString("time"))})" else ""
            t.optString("text") + time
        }
        return if (tasks.size > NAMES) "$shown, +${tasks.size - NAMES} more" else shown
    }

    fun fire(ctx: Context) {
        schedule(ctx)
        val m = kept(ctx) ?: run { Log.i(TAG, "morning: nothing kept (off, or Mullo not opened since the update)"); return }
        val today = LocalDate.now()
        val tasks = m.optJSONArray("tasks") ?: JSONArray()
        val lines = linesFor(tasks, today) ?: run { Log.i(TAG, "morning: nothing due today or overdue"); return }
        val reply = JSONObject()
            .put("note", "morning-$today")
            .put("title", "Good morning")
            .put("kind", "morning")
            .put("lines", JSONArray(lines))
            .put("at", System.currentTimeMillis())
        val delivered = runCatching {
            val watches = WatchAi.replyWatches(ctx)
            watches.isNotEmpty() && WatchAi.sendReply(ctx, watches, reply)
        }.getOrDefault(false)
        Log.i(TAG, "morning: ${lines.size} line(s), watch ${if (delivered) "took it" else "not reached"}")
        notifyPhone(ctx, lines, countsFor(tasks, today) ?: lines.first(), localOnly = delivered)
    }

    private fun notifyPhone(ctx: Context, lines: List<String>, counts: String, localOnly: Boolean) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Morning summary", NotificationManager.IMPORTANCE_LOW).apply {
            description = "What's due today and overdue, each morning"
        })
        val open = PendingIntent.getActivity(
            ctx, NOTIFY_ID,
            Intent(ctx, MainActivity::class.java).setAction(ACTION_OPEN)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val text = lines.joinToString("\n")
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Good morning")
            .setContentText(lines.first())
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setLocalOnly(localOnly)
            .setVisibility(if (Reminders.hideOnLock(ctx)) Notification.VISIBILITY_SECRET else Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Good morning")
                .setContentText(counts)
                .build())
            .build()
        runCatching { nm.notify(NOTIFY_ID, n) }
    }
}
