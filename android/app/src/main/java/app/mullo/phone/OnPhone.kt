package app.mullo.phone

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.ServiceInfo
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineTransducerModelConfig
import com.k2fsa.sherpa.onnx.SileroVadModelConfig
import com.k2fsa.sherpa.onnx.Vad
import com.k2fsa.sherpa.onnx.VadModelConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

object OnPhone {
    private const val TAG = "MulloOnPhone"
    private const val REPO = "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78"
    private class ModelFile(val name: String, val size: Long, val sha256: String)
    private val FILES = listOf(
        ModelFile("encoder.int8.onnx", 652_184_281, "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247"),
        ModelFile("decoder.int8.onnx", 11_845_275, "179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e"),
        ModelFile("joiner.int8.onnx", 6_355_277, "3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3"),
        ModelFile("tokens.txt", 93_939, "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"),
    )
    private val TOTAL = FILES.sumOf { it.size }
    val LANGUAGES = setOf("bg", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "de", "el", "hu", "it", "lv", "lt",
        "mt", "pl", "pt", "ro", "sk", "sl", "es", "sv", "ru", "uk")
    private const val RATE = 16_000
    private const val MIN_RAM = 5L * 1024 * 1024 * 1024
    private const val MIN_BATTERY = 15
    private const val WORK = "on-phone-model"
    private const val RUN = "on-phone-"
    private const val CHANNEL = "on_phone"
    private const val PREFS = "mullo"
    private const val ON = "on_phone"

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    fun dir(ctx: Context) = File(ctx.noBackupFilesDir, "parakeet-v3")
    private fun ok(ctx: Context) = File(dir(ctx), ".checked")

    fun isOn(ctx: Context) = prefs(ctx).getBoolean(ON, false)
    fun ready(ctx: Context) = ok(ctx).exists() && FILES.all { File(dir(ctx), it.name).length() == it.size }
    fun phoneCanRun(ctx: Context): Boolean {
        val mem = ActivityManager.MemoryInfo().also { ctx.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
        return Build.SUPPORTED_64_BIT_ABIS.isNotEmpty() && mem.totalMem >= MIN_RAM
    }

    @Volatile private var got = 0L
    @Volatile private var problem: String? = null

    fun status(ctx: Context): JSONObject {
        val supported = phoneCanRun(ctx)
        val on = isOn(ctx)
        val running = WorkManager.getInstance(ctx).getWorkInfosForUniqueWork(WORK).get()
            .any { it.state == androidx.work.WorkInfo.State.RUNNING }
        val state = when {
            !on -> "off"
            ready(ctx) -> "ready"
            running -> "downloading"
            problem != null -> "failed"
            else -> "waiting"
        }
        return JSONObject().put("supported", supported).put("on", on).put("state", state)
            .put("got", if (state == "ready") TOTAL else got.coerceAtMost(TOTAL)).put("total", TOTAL)
            .put("error", problem ?: JSONObject.NULL).put("languages", JSONArray(LANGUAGES.sorted())).put("engine", "parakeet")
            .put("downloaded", ready(ctx))
    }

    fun set(ctx: Context, on: Boolean): JSONObject {
        prefs(ctx).edit().putBoolean(ON, on && phoneCanRun(ctx)).apply()
        val wm = WorkManager.getInstance(ctx)
        if (on && phoneCanRun(ctx)) {
            problem = null
            if (!ready(ctx)) {
                val req = OneTimeWorkRequestBuilder<OnPhoneDownload>()
                    .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).setRequiresStorageNotLow(true).build())
                    .build()
                wm.enqueueUniqueWork(WORK, ExistingWorkPolicy.KEEP, req)
            }
        } else {
            wm.cancelUniqueWork(WORK)
            problem = null
        }
        return status(ctx)
    }

    fun remove(ctx: Context): JSONObject {
        prefs(ctx).edit().putBoolean(ON, false).apply()
        WorkManager.getInstance(ctx).cancelUniqueWork(WORK)
        dir(ctx).deleteRecursively()
        got = 0
        problem = null
        return status(ctx)
    }

    fun download(ctx: Context, progress: (Long) -> Unit): Boolean {
        val d = dir(ctx).apply { mkdirs() }
        try {
            var before = 0L
            for (f in FILES) {
                val dest = File(d, f.name)
                if (dest.length() == f.size && ok(ctx).exists()) { before += f.size; continue }
                val part = File(d, f.name + ".part")
                if (dest.length() != f.size) {
                    while (part.length() < f.size) {
                        if (!isOn(ctx)) return false
                        val c = URL("$REPO/${f.name}").openConnection() as HttpURLConnection
                        c.connectTimeout = 20_000
                        c.readTimeout = 60_000
                        if (part.length() > 0) c.setRequestProperty("Range", "bytes=${part.length()}-")
                        val code = c.responseCode
                        if (code != 200 && code != 206) throw IllegalStateException("Hugging Face answered $code")
                        if (code == 200 && part.length() > 0) part.delete()
                        c.inputStream.use { input ->
                            FileOutputStream(part, true).use { out ->
                                val buf = ByteArray(256 * 1024)
                                var n: Int
                                var last = 0L
                                while (input.read(buf).also { n = it } >= 0) {
                                    if (!isOn(ctx)) return false
                                    out.write(buf, 0, n)
                                    got = before + part.length()
                                    if (got - last > 4_000_000) { last = got; progress(got) }
                                }
                            }
                        }
                    }
                    if (sha256(part) != f.sha256) { part.delete(); throw IllegalStateException("${f.name} didn't match its checksum") }
                    part.renameTo(dest)
                }
                before += f.size
                got = before
                progress(got)
            }
            ok(ctx).writeText(System.currentTimeMillis().toString())
            problem = null
            return true
        } catch (e: Exception) {
            Log.i(TAG, "model download: ${e.message}")
            problem = "The download stopped. It tries again on Wi-Fi."
            throw e
        }
    }

    private fun sha256(f: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { input ->
            val buf = ByteArray(1 shl 20)
            var n: Int
            while (input.read(buf).also { n = it } >= 0) md.update(buf, 0, n)
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    fun whyNot(ctx: Context, language: String?, target: String? = null, phoneState: Boolean = true): String? {
        val lang = language?.substringBefore('-')?.lowercase()
        return when {
            !isOn(ctx) -> "off"
            lang == null || lang !in LANGUAGES -> "language"
            target != null && target.substringBefore('-').lowercase() != lang -> "translation"
            !ready(ctx) -> "not downloaded yet"
            phoneState && lowBattery(ctx) -> "battery"
            phoneState && hot(ctx) -> "hot"
            else -> null
        }
    }

    fun lowBattery(ctx: Context): Boolean {
        val bm = ctx.getSystemService(BatteryManager::class.java)
        return !bm.isCharging && bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) in 0 until MIN_BATTERY
    }

    fun hot(ctx: Context): Boolean =
        ctx.getSystemService(PowerManager::class.java).currentThermalStatus >= PowerManager.THERMAL_STATUS_SEVERE

    private fun recognizer(ctx: Context): OfflineRecognizer {
        val d = dir(ctx)
        return OfflineRecognizer(config = OfflineRecognizerConfig(
            featConfig = FeatureConfig(sampleRate = RATE, featureDim = 80),
            modelConfig = OfflineModelConfig(
                transducer = OfflineTransducerModelConfig(
                    encoder = File(d, "encoder.int8.onnx").path,
                    decoder = File(d, "decoder.int8.onnx").path,
                    joiner = File(d, "joiner.int8.onnx").path,
                ),
                tokens = File(d, "tokens.txt").path,
                modelType = "nemo_transducer",
                numThreads = Runtime.getRuntime().availableProcessors().coerceIn(1, 4),
            ),
        ))
    }

    @Synchronized
    fun transcribe(ctx: Context, audio: File, progress: (Double) -> Unit = {}): JSONArray {
        val started = System.currentTimeMillis()
        val rec = recognizer(ctx)
        val vad = Vad(ctx.assets, VadModelConfig(
            sileroVadModelConfig = SileroVadModelConfig(model = "silero_vad.onnx", minSilenceDuration = 0.5f, maxSpeechDuration = 20f),
            sampleRate = RATE,
        ))
        val lines = JSONArray()
        fun drain() {
            while (!vad.empty()) {
                val seg = vad.front()
                vad.pop()
                val stream = rec.createStream()
                try {
                    stream.acceptWaveform(seg.samples, RATE)
                    rec.decode(stream)
                    val text = rec.getResult(stream).text.trim()
                    if (text.isNotEmpty()) {
                        val start = seg.start * 1000 / RATE
                        lines.put(JSONObject().put("speaker", JSONObject.NULL).put("text", text)
                            .put("start_ms", start).put("end_ms", start + seg.samples.size * 1000L / RATE))
                    }
                } finally {
                    stream.release()
                }
            }
        }
        var audioMs = 0L
        try {
            val window = FloatArray(512)
            var filled = 0
            audioMs = decode16k(audio, { done -> progress(done) }) { samples, n ->
                for (i in 0 until n) {
                    window[filled++] = samples[i]
                    if (filled == window.size) { vad.acceptWaveform(window.copyOf()); filled = 0; drain() }
                }
            }
            if (filled > 0) vad.acceptWaveform(window.copyOf(filled))
            vad.flush()
            drain()
        } finally {
            vad.release()
            rec.release()
        }
        Log.i(TAG, "transcribed ${audioMs / 1000} s of audio in ${(System.currentTimeMillis() - started) / 1000} s, ${lines.length()} lines")
        return lines
    }

    private fun decode16k(file: File, progress: (Double) -> Unit, take: (FloatArray, Int) -> Unit): Long {
        val ex = MediaExtractor()
        try {
            ex.setDataSource(file.path)
            val track = (0 until ex.trackCount).firstOrNull {
                ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
            } ?: throw IllegalStateException("no audio in the file")
            ex.selectTrack(track)
            val format = ex.getTrackFormat(track)
            val durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else 0L
            val codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
            codec.configure(format, null, null, 0)
            codec.start()
            var rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            var channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            var pos = 0.0
            var prev = 0f
            var frames = 0L
            var out = FloatArray(8192)
            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var outputDone = false
            try {
                while (!outputDone) {
                    if (!inputDone) {
                        val i = codec.dequeueInputBuffer(10_000)
                        if (i >= 0) {
                            val n = ex.readSampleData(codec.getInputBuffer(i)!!, 0)
                            if (n < 0) {
                                codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                                inputDone = true
                            } else {
                                codec.queueInputBuffer(i, 0, n, ex.sampleTime, 0)
                                if (durationUs > 0) progress((ex.sampleTime.toDouble() / durationUs).coerceIn(0.0, 1.0))
                                ex.advance()
                            }
                        }
                    }
                    val o = codec.dequeueOutputBuffer(info, 10_000)
                    if (o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        rate = codec.outputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                        channels = codec.outputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    } else if (o >= 0) {
                        val buf = codec.getOutputBuffer(o)!!.order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
                        val count = buf.remaining() / channels
                        val step = rate.toDouble() / RATE
                        val need = (count / step).toInt() + 2
                        if (out.size < need) out = FloatArray(need)
                        var n = 0
                        for (f in 0 until count) {
                            var s = 0f
                            for (c in 0 until channels) s += buf.get(f * channels + c)
                            val cur = s / channels / 32768f
                            while (pos <= frames) {
                                val t = (pos - (frames - 1)).toFloat()
                                out[n++] = prev + (cur - prev) * t.coerceIn(0f, 1f)
                                pos += step
                            }
                            prev = cur
                            frames += 1
                        }
                        if (n > 0) take(out, n)
                        codec.releaseOutputBuffer(o, false)
                        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                    }
                }
            } finally {
                codec.stop()
                codec.release()
            }
            progress(1.0)
            return if (rate > 0) frames * 1000 / rate else 0
        } finally {
            ex.release()
        }
    }

    private val progress = ConcurrentHashMap<String, Int>()
    private val JOB_ID = Regex("[A-Za-z0-9_-]{1,64}")
    private fun inbox(ctx: Context) = File(ctx.noBackupFilesDir, "on-phone").apply { mkdirs() }
    fun audioOf(ctx: Context, id: String) = File(inbox(ctx), "$id.audio")
    private fun answerOf(ctx: Context, id: String) = File(inbox(ctx), "$id.json")
    private const val FORGET_MS = 7L * 24 * 60 * 60 * 1000

    fun put(ctx: Context, id: String, base64: String, first: Boolean): Boolean {
        if (!JOB_ID.matches(id)) return false
        if (first) inbox(ctx).listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > FORGET_MS }?.forEach { it.delete() }
        val f = audioOf(ctx, id)
        return runCatching { FileOutputStream(f, !first).use { it.write(Base64.decode(base64, Base64.DEFAULT)) } }.isSuccess
    }

    fun start(ctx: Context, id: String, language: String?): JSONObject {
        if (!JOB_ID.matches(id)) return JSONObject().put("state", "failed").put("error", "bad id")
        whyNot(ctx, language, phoneState = false)?.let { return JSONObject().put("state", "failed").put("error", it) }
        if (!audioOf(ctx, id).exists()) return JSONObject().put("state", "failed").put("error", "no audio")
        val req = OneTimeWorkRequestBuilder<OnPhoneJob>()
            .setInputData(androidx.work.workDataOf("id" to id))
            .setConstraints(Constraints.Builder().setRequiresBatteryNotLow(true).build())
            .setBackoffCriteria(androidx.work.BackoffPolicy.LINEAR, 10, java.util.concurrent.TimeUnit.MINUTES)
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork(RUN + id, ExistingWorkPolicy.KEEP, req)
        return result(ctx, id)
    }

    fun result(ctx: Context, id: String): JSONObject {
        if (!JOB_ID.matches(id)) return JSONObject().put("state", "unknown")
        val answer = answerOf(ctx, id)
        if (answer.exists()) {
            val j = runCatching { JSONObject(answer.readText()) }.getOrNull() ?: JSONObject().put("state", "failed").put("error", "unreadable")
            answer.delete()
            audioOf(ctx, id).delete()
            progress.remove(id)
            return j
        }
        val info = WorkManager.getInstance(ctx).getWorkInfosForUniqueWork(RUN + id).get().lastOrNull()
        return when (info?.state) {
            androidx.work.WorkInfo.State.RUNNING -> JSONObject().put("state", "working").put("progress", progress[id] ?: 0)
            androidx.work.WorkInfo.State.ENQUEUED, androidx.work.WorkInfo.State.BLOCKED ->
                if (lowBattery(ctx)) JSONObject().put("state", "waiting").put("why", "battery")
                else if (hot(ctx)) JSONObject().put("state", "waiting").put("why", "hot")
                else JSONObject().put("state", "working").put("progress", 0)
            else -> JSONObject().put("state", "unknown")
        }
    }

    fun answer(ctx: Context, id: String, json: JSONObject) {
        val tmp = File(inbox(ctx), "$id.json.part")
        tmp.writeText(json.toString())
        tmp.renameTo(answerOf(ctx, id))
        progress.remove(id)
    }

    fun setProgress(id: String, percent: Int) { progress[id] = percent }

    fun transcribingInfo(ctx: Context, percent: Int): ForegroundInfo {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "On-phone transcription", NotificationManager.IMPORTANCE_LOW))
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Transcribing on this phone")
            .setProgress(100, percent.coerceIn(0, 100), percent <= 0)
            .setOngoing(true)
            .build()
        return if (Build.VERSION.SDK_INT >= 29) ForegroundInfo(RUN_NOTIFY_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else ForegroundInfo(RUN_NOTIFY_ID, n)
    }
    private const val RUN_NOTIFY_ID = 4602

    fun foregroundInfo(ctx: Context, gotBytes: Long): ForegroundInfo {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "On-phone transcription", NotificationManager.IMPORTANCE_LOW))
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Getting on-phone transcription ready")
            .setContentText("${gotBytes / 1_000_000} of ${TOTAL / 1_000_000} MB, on Wi-Fi")
            .setProgress(100, (gotBytes * 100 / TOTAL).toInt(), false)
            .setOngoing(true)
            .build()
        return if (Build.VERSION.SDK_INT >= 29) ForegroundInfo(NOTIFY_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else ForegroundInfo(NOTIFY_ID, n)
    }
    private const val NOTIFY_ID = 4601
}

class OnPhoneDownload(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        if (!OnPhone.isOn(applicationContext)) return Result.success()
        runCatching { setForegroundAsync(OnPhone.foregroundInfo(applicationContext, 0)).get() }
        return try {
            if (OnPhone.download(applicationContext) { got -> runCatching { setForegroundAsync(OnPhone.foregroundInfo(applicationContext, got)) } }) {
                Result.success()
            } else Result.success()
        } catch (_: Exception) {
            if (runAttemptCount < 5) Result.retry() else Result.failure()
        }
    }

    override fun getForegroundInfo(): ForegroundInfo = OnPhone.foregroundInfo(applicationContext, 0)
}

class OnPhoneJob(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        val ctx = applicationContext
        val id = inputData.getString("id") ?: return Result.success()
        val audio = OnPhone.audioOf(ctx, id)
        fun end(json: JSONObject): Result { OnPhone.answer(ctx, id, json); return Result.success() }
        if (!audio.exists()) return end(JSONObject().put("state", "failed").put("error", "no audio"))
        if (!OnPhone.isOn(ctx) || !OnPhone.ready(ctx)) return end(JSONObject().put("state", "failed").put("error", "off"))
        if (OnPhone.hot(ctx)) return if (runAttemptCount < 12) Result.retry() else end(JSONObject().put("state", "failed").put("error", "hot"))
        runCatching { setForegroundAsync(OnPhone.transcribingInfo(ctx, 0)).get() }
        return try {
            var shown = 0
            val lines = OnPhone.transcribe(ctx, audio) { p ->
                val percent = (p * 100).toInt()
                OnPhone.setProgress(id, percent)
                if (percent - shown >= 5) { shown = percent; runCatching { setForegroundAsync(OnPhone.transcribingInfo(ctx, percent)) } }
            }
            end(JSONObject().put("state", "done").put("segments", lines))
        } catch (e: Throwable) {
            Log.i("MulloOnPhone", "on-phone transcription failed: ${e.message}")
            if (runAttemptCount < 2) Result.retry() else end(JSONObject().put("state", "failed").put("error", e.message ?: "failed"))
        }
    }

    override fun getForegroundInfo(): ForegroundInfo = OnPhone.transcribingInfo(applicationContext, 0)
}

class MulloOnPhoneJs(private val ctx: Context) {
    @JavascriptInterface
    fun status(@Suppress("UNUSED_PARAMETER") language: String?): String = OnPhone.status(ctx).toString()

    @JavascriptInterface
    fun set(on: Boolean, @Suppress("UNUSED_PARAMETER") language: String?): String = OnPhone.set(ctx, on).toString()

    @JavascriptInterface
    fun remove(): String = OnPhone.remove(ctx).toString()

    @JavascriptInterface
    fun can(language: String?, target: String?): String =
        OnPhone.whyNot(ctx, language?.ifBlank { null }, target?.ifBlank { null }, phoneState = false)
            ?.let { JSONObject().put("ok", false).put("why", it).toString() } ?: JSONObject().put("ok", true).toString()

    @JavascriptInterface
    fun put(id: String, base64: String, first: Boolean): Boolean = OnPhone.put(ctx, id, base64, first)

    @JavascriptInterface
    fun start(id: String, language: String?): String = OnPhone.start(ctx, id, language?.ifBlank { null }).toString()

    @JavascriptInterface
    fun result(id: String): String = OnPhone.result(ctx, id).toString()
}
