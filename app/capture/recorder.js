const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
const AUDIO_BPS = 32_000;

export function recordingSupported() {
  if (nativeRecorder()) return true;
  return typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
}

const nativeRecorder = () => globalThis.MulloRecorder ?? null;

async function startNativeRecorder(rec, { id = null } = {}) {
  try {
    await rec.start(id);
  } catch (err) {
    const msg = String(err?.message ?? err);
    throw Object.assign(new Error(msg), { name: msg === 'denied' ? 'NotAllowedError' : 'Error' });
  }
  const startedAt = Date.now();
  let pausedMs = 0;
  let pausedAt = null;
  let level = 0;
  let onLost = null;
  let lost = false;
  let stopping = false;
  const poll = setInterval(async () => {
    try {
      const p = await rec.poll();
      level = Number(p?.level) || 0;
      if (p?.state === 'lost' && !stopping && !lost) { lost = true; onLost?.(); }
    } catch {  }
  }, 150);
  const elapsed = () => Date.now() - startedAt - pausedMs - (pausedAt ? Date.now() - pausedAt : 0);
  return {
    mime: 'audio/mp4',
    native: true,
    elapsed,
    level: () => level,
    get paused() { return pausedAt !== null; },
    whenLost(cb) { onLost = cb; if (lost) cb(); },
    pause() { if (pausedAt === null) { rec.pause(); pausedAt = Date.now(); } },
    resume() { if (pausedAt !== null) { rec.resume(); pausedMs += Date.now() - pausedAt; pausedAt = null; } },
    async stop({ upload = false, keep = false } = {}) {
      stopping = true;
      clearInterval(poll);
      const out = await rec.stop({ upload: Boolean(upload), keep: Boolean(keep) });
      const { blob, durationMs, pauses = null } = out;
      const fileId = typeof out.id === 'string' ? out.id : null;
      return {
        blob, durationMs: durationMs || elapsed(), pauses, upload: out.upload ?? null,
        saved() { if (fileId && typeof rec.saved === 'function') { try { rec.saved(fileId); } catch {  } } },
      };
    },
  };
}

function pickMime() {
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported?.(m)) ?? '';
}

export async function startRecorder({ id = null } = {}) {
  const rec = nativeRecorder();
  if (rec) return startNativeRecorder(rec, { id });
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const mime = pickMime();
  const recorder = new MediaRecorder(stream, { audioBitsPerSecond: AUDIO_BPS, ...(mime ? { mimeType: mime } : {}) });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };

  const ctx = new AudioContext();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Uint8Array(analyser.fftSize);

  let stopping = false;
  let onLost = null;
  let lost = false;
  const loseMic = () => {
    if (stopping || lost) return;
    lost = true;
    onLost?.();
  };
  stream.getTracks().forEach((t) => { t.onended = loseMic; });
  recorder.onstop = loseMic;
  recorder.onerror = loseMic;

  const startedAt = Date.now();
  let pausedMs = 0;
  let pausedAt = null;
  recorder.start(1000);

  const elapsed = () => Date.now() - startedAt - pausedMs - (pausedAt ? Date.now() - pausedAt : 0);
  const pauses = [];
  let pausedFileMs = 0;
  const closePause = () => {
    if (pausedAt === null) return;
    const length = Date.now() - pausedAt;
    pauses.push({ at_ms: pausedFileMs, length_ms: length, reason: 'person' });
    pausedMs += length;
    pausedAt = null;
  };

  return {
    mime: recorder.mimeType || mime || 'audio/webm',
    elapsed,
    level() {
      analyser.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      return Math.min(1, peak / 64);
    },
    get paused() { return recorder.state === 'paused'; },
    whenLost(cb) { onLost = cb; if (lost) cb(); },
    pause() { if (recorder.state === 'recording') { pausedFileMs = elapsed(); recorder.pause(); pausedAt = Date.now(); } },
    resume() {
      if (recorder.state === 'paused') { recorder.resume(); closePause(); }
    },
    stop() {
      stopping = true;
      return new Promise((resolve) => {
        const durationMs = elapsed();
        closePause();
        const done = () => {
          stream.getTracks().forEach((t) => t.stop());
          ctx.close().catch(() => {});
          resolve({ blob: new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }), durationMs, pauses, saved() {} });
        };
        if (recorder.state === 'inactive') { done(); return; }
        recorder.onstop = done;
        recorder.stop();
      });
    },
  };
}
