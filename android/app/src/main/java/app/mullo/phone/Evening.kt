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

object Evening {
    private const val PREFS = "mullo"
    private const val KEY = "evening"
    private const val CHANNEL = "evening"
    private const val NOTIFY_ID = 49
    private const val MAX = 100
    private const val WINDOW_MS = 10 * 60_000L
    const val ACTION_EVENING = "app.mullo.phone.EVENING"
    const val ACTION_OPEN = "app.mullo.phone.OPEN_WRAPUP"
    const val HASH = "#/ai/wrapup"
    private val KINDS = setOf("draft", "update", "repeat", "claude", "answer")
    private val HHMM = Regex("([01]\\d|2[0-3]):[0-5]\\d")
    private val DAY = Regex("\\d{4}-\\d{2}-\\d{2}")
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
            val kind = x.optString("kind").takeIf { it in KINDS } ?: continue
            val item = JSONObject().put("kind", kind)
            x.optString("task").takeIf(Reminders::validId)?.let { item.put("task", it) }
            x.optString("from").takeIf { DAY.matches(it) }?.let { item.put("from", it) }
            out.put(item)
        }
        return out
    }

    fun tapped(ctx: Context, tap: JSONObject) {
        synchronized(lock) {
            val m = kept(ctx) ?: return
            val items = m.optJSONArray("items") ?: return
            val left = JSONArray()
            for (i in 0 until items.length()) items.optJSONObject(i)?.let { x -> afterTap(x, tap)?.let { left.put(it) } }
            prefs(ctx).edit().putString(KEY, m.put("items", left).toString()).apply()
        }
    }

    fun afterTap(item: JSONObject, tap: JSONObject): JSONObject? {
        val base = tap.optString("id").substringBefore('@')
        if (base.isEmpty() || item.optString("task") != base) return item
        return when (tap.optString("act")) {
            "done" -> null
            "snooze" -> tap.optString("date").takeIf { DAY.matches(it) }?.let { JSONObject(item.toString()).put("from", it) } ?: item
            else -> item
        }
    }

    private fun kept(ctx: Context): JSONObject? =
        runCatching { prefs(ctx).getString(KEY, null)?.let(::JSONObject) }.getOrNull()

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
        ctx, 1,
        Intent(ctx, ReminderReceiver::class.java).setAction(ACTION_EVENING).setData(Uri.parse("mullo-reminder://evening")),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    fun linesFor(items: JSONArray, today: LocalDate): Pair<String, String>? {
        val todayKey = today.toString()
        val n = mutableMapOf<String, Int>()
        var total = 0
        for (i in 0 until items.length()) {
            val x = items.optJSONObject(i) ?: continue
            val from = x.optString("from")
            if (from.isNotEmpty() && from > todayKey) continue
            n[x.optString("kind")] = (n[x.optString("kind")] ?: 0) + 1
            total++
        }
        if (total == 0) return null
        fun part(kind: String, one: String, many: String) = n[kind]?.let { "$it ${if (it == 1) one else many}" }
        val counts = listOfNotNull(
            part("draft", "draft", "drafts"),
            part("update", "update", "updates"),
            part("repeat", "repeat", "repeats"),
            part("claude", "Claude answer", "Claude answers"),
            part("answer", "answer", "answers"),
        ).joinToString(" · ")
        return "$total waiting for you today" to counts
    }

    fun fire(ctx: Context) {
        try {
            val m = kept(ctx) ?: return
            val (title, counts) = linesFor(m.optJSONArray("items") ?: JSONArray(), LocalDate.now()) ?: return
            notifyPhone(ctx, title, counts)
        } finally {
            schedule(ctx)
        }
    }

    private fun notifyPhone(ctx: Context, title: String, counts: String) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Evening wrap-up", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "What's waiting for you, once each evening"
        })
        val open = PendingIntent.getActivity(
            ctx, NOTIFY_ID,
            Intent(ctx, MainActivity::class.java).setAction(ACTION_OPEN)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(counts)
            .setContentIntent(open)
            .setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .build()
        runCatching { nm.notify(NOTIFY_ID, n) }
    }
}
