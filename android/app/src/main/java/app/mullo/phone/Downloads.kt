package app.mullo.phone

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.widget.Toast
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

object Downloads {
    private const val MAX_BYTES = 1L shl 30
    private const val MAX_OPEN = 4

    private class Writing(val uri: Uri, val out: OutputStream, var size: Long)
    private val writing = ConcurrentHashMap<String, Writing>()

    fun begin(ctx: Context, name: String, mime: String): String {
        val type = mime.substringBefore(';').trim().lowercase()
        if (!Regex("audio/[a-z0-9.+-]{1,40}|video/webm").matches(type)) return ""
        if (writing.size >= MAX_OPEN) return ""
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, cleanName(name))
            put(MediaStore.Downloads.MIME_TYPE, type)
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val resolver = ctx.contentResolver
        val uri = try { resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) } catch (_: Exception) { null } ?: return ""
        val out = try { resolver.openOutputStream(uri) } catch (_: Exception) { null }
        if (out == null) {
            runCatching { resolver.delete(uri, null, null) }
            return ""
        }
        val id = UUID.randomUUID().toString()
        writing[id] = Writing(uri, out, 0)
        return id
    }

    fun append(ctx: Context, id: String, base64: String): Boolean {
        val w = writing[id] ?: return false
        val bytes = try { Base64.decode(base64, Base64.DEFAULT) } catch (_: IllegalArgumentException) { drop(ctx, id); return false }
        if (w.size + bytes.size > MAX_BYTES) { drop(ctx, id); return false }
        return try {
            w.out.write(bytes)
            w.size += bytes.size
            true
        } catch (_: Exception) {
            drop(ctx, id)
            false
        }
    }

    fun finish(ctx: Context, id: String): Boolean {
        val w = writing.remove(id) ?: return false
        return try {
            w.out.close()
            if (w.size == 0L) throw IllegalStateException("empty")
            ctx.contentResolver.update(w.uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            toast(ctx, "Saved to Downloads: ${savedName(ctx, w.uri)}")
            true
        } catch (_: Exception) {
            runCatching { ctx.contentResolver.delete(w.uri, null, null) }
            toast(ctx, "Couldn't save the audio.")
            false
        }
    }

    fun cancel(ctx: Context, id: String) {
        drop(ctx, id)
        toast(ctx, "Couldn't save the audio.")
    }

    private fun drop(ctx: Context, id: String) {
        val w = writing.remove(id) ?: return
        runCatching { w.out.close() }
        runCatching { ctx.contentResolver.delete(w.uri, null, null) }
    }

    private fun savedName(ctx: Context, uri: Uri): String = runCatching {
        ctx.contentResolver.query(uri, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }
    }.getOrNull() ?: "the audio"

    fun cleanName(name: String): String {
        val dot = name.lastIndexOf('.')
        val ext = if (dot > 0) name.substring(dot + 1).lowercase().takeIf { Regex("[a-z0-9]{1,5}").matches(it) } else null
        val base = (if (ext != null) name.substring(0, dot) else name)
            .replace(Regex("[^\\p{L}\\p{N} _-]+"), " ").replace(Regex("\\s+"), " ").trim().take(80).trim()
            .ifEmpty { "Mullo audio" }
        return if (ext != null) "$base.$ext" else "$base.webm"
    }

    private fun toast(ctx: Context, text: String) {
        Handler(Looper.getMainLooper()).post { Toast.makeText(ctx.applicationContext, text, Toast.LENGTH_LONG).show() }
    }
}
