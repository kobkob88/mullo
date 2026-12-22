package app.mullo.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import com.google.android.gms.wearable.ChannelClient
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

class InboxService : WearableListenerService() {

    companion object {
        private const val TAG = "Mullo"
        private const val CHANNEL = "watch"
        private const val NOTIFY_ID = 7
        private val openedAt = ConcurrentHashMap<String, Long>()
    }

    override fun onMessageReceived(event: MessageEvent) {
        if (event.path == Inbox.PATH_DELETE) {
            runCatching { JSONObject(String(event.data)).optString("note") }.getOrNull()?.let { WatchAi.deletedOnWatch(applicationContext, it) }
            return
        }
        if (event.path == Afternoon.PATH_ANSWER) {
            runCatching { JSONObject(String(event.data)) }.getOrNull()?.let { Afternoon.answered(applicationContext, it) }
            return
        }
        if (event.path != Inbox.PATH_OFFER) return
        val meta = JSONObject(String(event.data))
        val id = meta.optString("id")
        if (Inbox.parseFilePath("${Inbox.PATH_FILE}$id/0/x") == null) return
        Inbox.offer(this, id).writeText(meta.toString())
    }

    override fun onChannelOpened(channel: ChannelClient.Channel) {
        val (id, size, _) = Inbox.parseFilePath(channel.path) ?: return
        if (Inbox.audio(this, id).exists()) {
            if (!Inbox.received(this, id).exists()) {
                val offer = Inbox.offer(this, id).takeIf { it.exists() }?.readText()?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()
                Inbox.received(this, id).writeText(offer.put("id", id).put("size", size).put("received_at", System.currentTimeMillis()).toString())
                Inbox.offer(this, id).delete()
            }
            Wearable.getChannelClient(this).close(channel)
            ack(channel.nodeId, id, ok = true, ms = 0, reason = "already here")
            return
        }
        openedAt[channel.path] = SystemClock.elapsedRealtime()
        Log.i(TAG, "← receiving $id (${size / 1024} KB)")
        Wearable.getChannelClient(this).receiveFile(channel, Uri.fromFile(Inbox.part(this, id)), false)
    }

    override fun onInputClosed(channel: ChannelClient.Channel, closeReason: Int, appSpecificErrorCode: Int) {
        val (id, size, sha) = Inbox.parseFilePath(channel.path) ?: return
        val ms = SystemClock.elapsedRealtime() - (openedAt.remove(channel.path) ?: SystemClock.elapsedRealtime())
        val part = Inbox.part(this, id)
        val checked = when {
            closeReason != ChannelClient.ChannelCallback.CLOSE_REASON_NORMAL -> "channel closed ($closeReason)"
            !part.exists() -> "no file"
            part.length() != size -> "size ${part.length()} ≠ $size"
            Inbox.sha256(part) != sha -> "hash mismatch"
            else -> null
        }
        var reason = checked
        if (reason == null) {
            val offer = Inbox.offer(this, id).takeIf { it.exists() }?.readText()?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()
            val received = offer.put("id", id).put("size", size).put("transfer_ms", ms)
                .put("received_at", System.currentTimeMillis())
            Inbox.received(this, id).writeText(received.toString())
            if (!part.renameTo(Inbox.audio(this, id))) {
                Inbox.received(this, id).delete()
                reason = "could not keep the file"
            }
        }
        if (reason != null) {
            part.delete()
            Log.i(TAG, "✗ $id: $reason")
            ack(channel.nodeId, id, ok = false, ms = ms, reason = reason)
            return
        }
        Inbox.offer(this, id).delete()
        ack(channel.nodeId, id, ok = true, ms = ms, reason = null)
        when {
            MainActivity.onWatchRecording?.invoke() == true -> Unit
            WatchAi.canRun(this) -> WatchAi.enqueue(this, id)
            else -> notifyArrived(
                Inbox.received(this, id).takeIf { it.exists() }?.readText()
                    ?.let { runCatching { JSONObject(it) }.getOrNull() }?.optLong("duration_ms") ?: 0L,
            )
        }
    }

    private fun notifyArrived(durationMs: Long) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "From your watch", NotificationManager.IMPORTANCE_DEFAULT))
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val s = durationMs / 1000
        val n = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Recording from your watch")
            .setContentText("%d:%02d · open Mullo to transcribe it".format(s / 60, s % 60))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        runCatching { nm.notify(NOTIFY_ID, n) }
    }

    private fun ack(nodeId: String, id: String, ok: Boolean, ms: Long, reason: String?) {
        val body = JSONObject().put("id", id).put("ok", ok).put("ms", ms)
        if (reason != null) body.put("reason", reason)
        Wearable.getMessageClient(this).sendMessage(nodeId, Inbox.PATH_ACK, body.toString().toByteArray())
    }
}
