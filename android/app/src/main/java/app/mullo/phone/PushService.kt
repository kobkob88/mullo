package app.mullo.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) = Push.saveToken(applicationContext, token)

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data
        if (data["kind"] == "watch_reply") {
            if (!MainActivity.inFront && Cloud.hasMulloSession(this)) data["note"]?.let { WatchAi.enqueueReply(applicationContext, it) }
            return
        }
        if (data["kind"] == "watch_forget") {
            data["note"]?.let { WatchAi.forgetOnWatch(applicationContext, it) }
            return
        }
        if (data["kind"] == "account_changed") {
            if (!MainActivity.inFront && Cloud.hasMulloSession(this)) {
                AccountChanged.enqueue(applicationContext, AccountChanged.ids(data["tasks"]), AccountChanged.ids(data["notes"]))
            }
            return
        }
        if (data["kind"] != "note_ready") return
        if (MainActivity.inFront || !Cloud.hasMulloSession(this)) return
        val onWatch = data["watch"] == "1" && WatchAi.replyWatches(applicationContext).isNotEmpty()
        Push.showReady(this, data["note"], data["title"], data["body"], localOnly = onWatch)
    }
}

object Push {
    const val ACTION_OPEN_NOTE = "app.mullo.phone.OPEN_NOTE"
    const val EXTRA_NOTE = "note"
    private const val PREFS = "mullo"
    private const val TOKEN = "push_token"
    private const val CHANNEL = "notes_ready"
    private const val NOTIFY_BASE = 7300
    private val ID = Regex("^[A-Za-z0-9_-]{1,64}$")

    @Volatile var onToken: (() -> Unit)? = null

    fun validId(id: String?) = id != null && ID.matches(id)

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun available(ctx: Context) = BuildConfig.PUSH && FirebaseApp.getApps(ctx).isNotEmpty()

    fun refresh(ctx: Context) {
        if (!available(ctx)) return
        runCatching {
            FirebaseMessaging.getInstance().token.addOnSuccessListener { saveToken(ctx.applicationContext, it) }
        }
    }

    fun saveToken(ctx: Context, token: String?) {
        if (token.isNullOrBlank() || token == prefs(ctx).getString(TOKEN, null)) return
        prefs(ctx).edit().putString(TOKEN, token).apply()
        onToken?.invoke()
    }

    fun info(ctx: Context): String = JSONObject()
        .put("platform", "android")
        .put("token", if (available(ctx)) prefs(ctx).getString(TOKEN, "") ?: "" else "")
        .put("allowed", ctx.getSystemService(NotificationManager::class.java).areNotificationsEnabled())
        .toString()

    fun showReady(ctx: Context, note: String?, title: String?, body: String?, localOnly: Boolean = false) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Notes ready", NotificationManager.IMPORTANCE_DEFAULT))
        val id = note?.takeIf(::validId)
        val open = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (id != null) open.setAction(ACTION_OPEN_NOTE).setData(Uri.parse("mullo-note://open/$id")).putExtra(EXTRA_NOTE, id)
        val tap = PendingIntent.getActivity(ctx, id?.hashCode() ?: 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title?.takeIf { it.isNotBlank() }?.take(80) ?: "Your note is ready")
            .apply { body?.takeIf { it.isNotBlank() }?.let { setContentText(it.take(80)) } }
            .setContentIntent(tap)
            .setAutoCancel(true)
            .setLocalOnly(localOnly)
            .build()
        runCatching { nm.notify(NOTIFY_BASE + ((id?.hashCode() ?: 0) and 0xFFF), n) }
    }
}
