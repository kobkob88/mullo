package app.mullo.phone

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

object Reminders {
    private const val PREFS = "mullo"
    private const val LIST = "reminders"
    private const val SET = "reminders_set"
    private const val TAPS = "reminder_taps"
    private const val CHANNEL = "reminders"
    private const val TAG = "reminder"
    private const val MAX = 64
    private const val INEXACT_WINDOW_MS = 10 * 60_000L
    private val ID = Regex("[A-Za-z0-9_-]{1,64}(@\\d{4}-\\d{2}-\\d{2})?")
    private val AT = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm")
    private val HHMM = DateTimeFormatter.ofPattern("HH:mm")
    private val lock = Any()

    const val ACTION_RING = "app.mullo.phone.REMINDER_RING"
    const val ACTION_DONE = "app.mullo.phone.REMINDER_DONE"
    const val ACTION_HOUR = "app.mullo.phone.REMINDER_HOUR"
    const val ACTION_TOMORROW = "app.mullo.phone.REMINDER_TOMORROW"
    const val ACTION_OPEN_TASK = "app.mullo.phone.OPEN_TASK"
    const val EXTRA_ID = "task"
    const val EXTRA_AT = "at"

    fun validId(id: String?) = id != null && ID.matches(id)

    fun taskOf(id: String) = id.substringBefore('@')

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun parseAt(at: String): LocalDateTime? = runCatching { LocalDateTime.parse(at, AT) }.getOrNull()

    private fun list(ctx: Context): JSONObject =
        runCatching { JSONObject(prefs(ctx).getString(LIST, null) ?: "{}") }.getOrDefault(JSONObject())

    private fun items(ctx: Context): List<JSONObject> {
        val a = list(ctx).optJSONArray("items") ?: return emptyList()
        return (0 until a.length()).mapNotNull { a.optJSONObject(it) }
    }

    fun save(ctx: Context, json: String) {
        val raw = runCatching { JSONObject(json) }.getOrNull() ?: return
        val waiting = synchronized(lock) { runCatching { JSONArray(prefs(ctx).getString(TAPS, "[]")) }.getOrDefault(JSONArray()) }
        val pending = (0 until waiting.length()).mapNotNull { waiting.optJSONObject(it) }.associateBy { it.optString("id") }
        val clean = JSONArray()
        val a = raw.optJSONArray("items") ?: JSONArray()
        for (i in 0 until minOf(a.length(), MAX)) {
            val it = a.optJSONObject(i) ?: continue
            val id = it.optString("id")
            val tap = pending[id]
            if (tap?.optString("act") == "done") continue
            val at = if (tap?.has("date") == true) "${tap.optString("date")}T${tap.optString("time")}" else it.optString("at")
            if (!validId(id) || parseAt(at) == null) continue
            clean.put(JSONObject()
                .put("id", id)
                .put("at", at)
                .put("text", it.optString("text").take(300))
                .put("from", if (it.isNull("from")) JSONObject.NULL else it.optString("from").take(200)))
        }
        val sent = (0 until clean.length()).map { clean.getJSONObject(it).optString("id") }.toSet()
        val on = raw.optBoolean("on", true)
        for (item in if (on) items(ctx) else emptyList()) {
            val tap = pending[item.optString("id")] ?: continue
            if (item.optString("id") in sent || !tap.has("date")) continue
            clean.put(JSONObject(item.toString()).put("at", "${tap.optString("date")}T${tap.optString("time")}"))
        }
        if (on) for (item in items(ctx)) {
            val note = item.optString("early").takeIf { it.isNotBlank() } ?: continue
            if (Inbox.validId(note) && Inbox.audio(ctx, note).exists()) clean.put(item)
        }
        channel(ctx)
        synchronized(lock) {
            prefs(ctx).edit().putString(LIST, JSONObject().put("on", on).put("hideOnLock", raw.optBoolean("hideOnLock")).put("items", clean).toString()).apply()
        }
        scheduleAll(ctx)
        Morning.save(ctx, raw.optJSONObject("morning"), pending)
        Evening.save(ctx, raw.optJSONObject("evening"))
        Afternoon.save(ctx, raw.optJSONObject("afternoon"))
    }

    fun early(ctx: Context, note: String, title: String, actions: JSONArray?) {
        if (actions == null || !Inbox.validId(note)) return
        val nowKey = LocalDateTime.now().format(AT)
        val add = mutableListOf<JSONObject>()
        for (i in 0 until minOf(actions.length(), 20)) {
            val a = actions.optJSONObject(i) ?: continue
            val day = a.optString("due_date")
            val time = a.optString("due_time")
            val at = "${day}T$time"
            if (a.isNull("due_date") || a.isNull("due_time") || parseAt(at) == null || at < nowKey) continue
            add += JSONObject()
                .put("id", "w$i-$note")
                .put("at", at)
                .put("text", a.optString("label").ifBlank { "A task is due" }.take(300))
                .put("from", title.take(200))
                .put("early", note)
        }
        if (add.isEmpty()) return
        synchronized(lock) {
            val l = list(ctx)
            if (!l.optBoolean("on", false)) return
            val ids = add.map { it.optString("id") }.toSet()
            val kept = JSONArray()
            items(ctx).filter { it.optString("id") !in ids }.forEach { kept.put(it) }
            add.forEach { kept.put(it) }
            prefs(ctx).edit().putString(LIST, l.put("items", kept).toString()).commit()
        }
        channel(ctx)
        scheduleAll(ctx)
    }

    fun patch(ctx: Context, change: (List<JSONObject>) -> List<JSONObject>) {
        synchronized(lock) {
            val l = list(ctx)
            if (!l.optBoolean("on", false)) return
            val next = JSONArray()
            change(items(ctx)).take(MAX).forEach { if (validId(it.optString("id")) && parseAt(it.optString("at")) != null) next.put(it) }
            prefs(ctx).edit().putString(LIST, l.put("items", next).toString()).commit()
        }
        scheduleAll(ctx)
    }

    fun scheduleAll(ctx: Context) = synchronized(lock) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val now = System.currentTimeMillis()
        val keep = mutableSetOf<String>()
        for (item in items(ctx)) {
            val id = item.optString("id")
            val at = item.optString("at")
            val millis = parseAt(at)?.atZone(ZoneId.systemDefault())?.toInstant()?.toEpochMilli() ?: continue
            if (millis < now - 60_000) continue
            val pi = ringIntent(ctx, id, at)
            if (exactAllowed(ctx)) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, millis, pi)
            else am.setWindow(AlarmManager.RTC_WAKEUP, millis, INEXACT_WINDOW_MS, pi)
            keep += id
        }
        val before = prefs(ctx).getStringSet(SET, emptySet()) ?: emptySet()
        for (id in before - keep) am.cancel(ringIntent(ctx, id, null))
        prefs(ctx).edit().putStringSet(SET, keep).apply()
    }

    fun hideOnLock(ctx: Context): Boolean = list(ctx).optBoolean("hideOnLock")

    fun exactAllowed(ctx: Context): Boolean =
        ctx.getSystemService(AlarmManager::class.java).canScheduleExactAlarms()

    fun askExact(ctx: Context) {
        val page = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:${ctx.packageName}"))
        MainActivity.openPage?.invoke(page) ?: runCatching { ctx.startActivity(page.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    private fun ringIntent(ctx: Context, id: String, at: String?): PendingIntent {
        val i = Intent(ctx, ReminderReceiver::class.java)
            .setAction(ACTION_RING)
            .setData(Uri.parse("mullo-reminder://ring/$id"))
            .putExtra(EXTRA_ID, id)
        if (at != null) i.putExtra(EXTRA_AT, at)
        return PendingIntent.getBroadcast(ctx, 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun tapIntent(ctx: Context, action: String, id: String) = PendingIntent.getBroadcast(
        ctx, 0,
        Intent(ctx, ReminderReceiver::class.java).setAction(action).setData(Uri.parse("mullo-reminder://$action/$id")).putExtra(EXTRA_ID, id),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun channel(ctx: Context): NotificationManager {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Task reminders", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "A task with a day and a time, at that time"
        })
        return nm
    }

    fun ring(ctx: Context, id: String, at: String?) {
        val item = items(ctx).firstOrNull { it.optString("id") == id } ?: return
        if (at != null && item.optString("at") != at) return
        val nm = channel(ctx)
        val text = item.optString("text").ifBlank { "A task is due" }
        val from = if (item.isNull("from")) null else item.optString("from").ifBlank { null }
        val early = item.optString("early").takeIf { Inbox.validId(it) }
        if (early != null) {
            if (Inbox.audio(ctx, early).exists()) ringEarly(ctx, nm, id, early, text, from)
            return
        }
        val open = PendingIntent.getActivity(
            ctx, 0,
            Intent(ctx, MainActivity::class.java).setAction(ACTION_OPEN_TASK).setData(Uri.parse("mullo-reminder://open/$id"))
                .putExtra(EXTRA_ID, id).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val hide = list(ctx).optBoolean("hideOnLock")
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(text)
            .apply { if (from != null) setContentText("from $from") }
            .setCategory(Notification.CATEGORY_REMINDER)
            .setContentIntent(open)
            .setAutoCancel(true)
            .setVisibility(if (hide) Notification.VISIBILITY_SECRET else Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Task reminder")
                .setContentText("Mullo")
                .build())
            .addAction(Notification.Action.Builder(null, "Done", tapIntent(ctx, ACTION_DONE, id)).build())
            .addAction(Notification.Action.Builder(null, "1 hour", tapIntent(ctx, ACTION_HOUR, id)).build())
            .addAction(Notification.Action.Builder(null, "Tomorrow", tapIntent(ctx, ACTION_TOMORROW, id)).build())
            .build()
        runCatching { nm.notify(TAG, id.hashCode(), n) }
    }

    private fun ringEarly(ctx: Context, nm: NotificationManager, id: String, note: String, text: String, from: String?) {
        val open = PendingIntent.getActivity(
            ctx, (note.hashCode() and 0xFFF) + 5000,
            Intent(ctx, MainActivity::class.java).setAction(Push.ACTION_OPEN_NOTE).setData(Uri.parse("mullo-note://open/$note"))
                .putExtra(Push.EXTRA_NOTE, note).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val hide = list(ctx).optBoolean("hideOnLock")
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(text)
            .apply { if (from != null) setContentText("from $from") }
            .setCategory(Notification.CATEGORY_REMINDER)
            .setContentIntent(open)
            .setAutoCancel(true)
            .setVisibility(if (hide) Notification.VISIBILITY_SECRET else Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(Notification.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Task reminder")
                .setContentText("Mullo")
                .build())
            .build()
        runCatching { nm.notify(TAG, id.hashCode(), n) }
    }

    fun tapped(ctx: Context, action: String, id: String) {
        ctx.getSystemService(NotificationManager::class.java).cancel(TAG, id.hashCode())
        val tap = JSONObject().put("key", "${System.currentTimeMillis()}-${id.hashCode()}").put("id", id)
        synchronized(lock) {
            val l = list(ctx)
            val all = l.optJSONArray("items") ?: JSONArray()
            val kept = JSONArray()
            for (i in 0 until all.length()) {
                val item = all.optJSONObject(i) ?: continue
                if (item.optString("id") != id) { kept.put(item); continue }
                if (action == ACTION_DONE) continue
                val was = parseAt(item.optString("at")) ?: LocalDateTime.now()
                val next = if (action == ACTION_HOUR) LocalDateTime.now().plusHours(1).truncatedTo(ChronoUnit.MINUTES)
                else LocalDate.now().plusDays(1).atTime(LocalTime.of(was.hour, was.minute))
                item.put("at", next.format(AT))
                tap.put("date", next.toLocalDate().toString()).put("time", next.toLocalTime().format(HHMM))
                kept.put(item)
            }
            tap.put("act", if (action == ACTION_DONE) "done" else "snooze")
            val taps = runCatching { JSONArray(prefs(ctx).getString(TAPS, "[]")) }.getOrDefault(JSONArray())
            if (taps.length() < 200) taps.put(tap)
            prefs(ctx).edit().putString(LIST, l.put("items", kept).toString()).putString(TAPS, taps.toString()).commit()
        }
        Morning.tapped(ctx, tap)
        Evening.tapped(ctx, tap)
        scheduleAll(ctx)
        MainActivity.onReminderTap?.invoke()
    }

    fun waitingTasks(ctx: Context): Set<String> {
        val a = runCatching { JSONArray(taps(ctx)) }.getOrDefault(JSONArray())
        return (0 until a.length()).mapNotNull { a.optJSONObject(it)?.optString("id") }.map { taskOf(it) }.toSet()
    }

    fun taps(ctx: Context): String = synchronized(lock) { prefs(ctx).getString(TAPS, "[]") ?: "[]" }

    fun tapsDone(ctx: Context, json: String) = synchronized(lock) {
        val done = runCatching { JSONArray(json) }.getOrNull() ?: return@synchronized
        val keys = (0 until done.length()).map { done.optString(it) }.toSet()
        val taps = runCatching { JSONArray(prefs(ctx).getString(TAPS, "[]")) }.getOrDefault(JSONArray())
        val left = JSONArray()
        for (i in 0 until taps.length()) taps.optJSONObject(i)?.let { if (it.optString("key") !in keys) left.put(it) }
        prefs(ctx).edit().putString(TAPS, left.toString()).apply()
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == Morning.ACTION_MORNING) {
            val done = goAsync()
            Thread { try { Morning.fire(ctx.applicationContext) } finally { done.finish() } }.start()
            return
        }
        if (intent.action == Evening.ACTION_EVENING) { Evening.fire(ctx.applicationContext); return }
        if (intent.action == Afternoon.ACTION_AFTERNOON) {
            val done = goAsync()
            Thread { try { Afternoon.fire(ctx.applicationContext) } finally { done.finish() } }.start()
            return
        }
        val id = intent.getStringExtra(Reminders.EXTRA_ID)?.takeIf(Reminders::validId) ?: return
        when (intent.action) {
            Reminders.ACTION_RING -> Reminders.ring(ctx, id, intent.getStringExtra(Reminders.EXTRA_AT))
            Reminders.ACTION_DONE, Reminders.ACTION_HOUR, Reminders.ACTION_TOMORROW -> Reminders.tapped(ctx, intent.action!!, id)
        }
    }
}

class ReminderReschedule : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        Reminders.scheduleAll(ctx)
        Morning.schedule(ctx)
        Evening.schedule(ctx)
        Afternoon.schedule(ctx)
    }
}
