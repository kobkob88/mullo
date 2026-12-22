import { retranscribe, processRecording, canTranscribe, aiEngineOn, stillTooLong, PHONE_WAITS, cancelServerWork, cancelServerJob, adoptWork, peekServerJob, paidBy } from './pipeline.js';
import { OWN_KEY_RETRY_CODE } from '../core/own-ai.js';
import { ABANDONED } from './engines/remote.js';
import { onPhoneSwitchOn } from './engines/phone.js';
import { TRIAL_LENGTH_CODE } from '../core/ai-plan.js';
import { TOO_LARGE_CODE } from '../core/transcribe-limits.js';
import { CONFIRM_LONG_CODE } from '../core/long-note.js';
import { getRecording, listRecordings, updateRecording } from './recordings.js';
import { transcriptFor } from './transcripts.js';
import { emit } from '../core/bus.js';
import { disk } from '../core/disk.js';
import { nativeUploadAvailable, nativeUploads, forgetNativeUpload, cancelNativeUpload, nativeUploadState } from '../core/native-upload.js';
import { markUploading } from './uploads.js';

const running = new Map();
const stops = new Map();
const slot = (recordingId) => `${thisDevice()}:${recordingId}`;

export const isRunning = (recordingId) => running.has(slot(recordingId));
export const activeJobs = () => [...running.keys()].filter((k) => k.startsWith(`${thisDevice()}:`)).length;

export const MAX_RUN_MS = 45 * 60_000;

const DEVICE = 'echo:device-id';
export function thisDevice() {
  let id = disk.get(DEVICE, null);
  if (!id) { id = globalThis.crypto.randomUUID(); disk.set(DEVICE, id); }
  return id;
}
const mine = (rec) => !rec.work_device || rec.work_device === thisDevice();

async function takeWork(recordingId) {
  const rec = await getRecording(recordingId);
  if (rec && rec.work_device !== thisDevice()) await updateRecording(recordingId, { work_device: thisDevice() });
}

export function markChoices(rec) {
  const t = rec?.transcribe_job;
  return t && !t.phone ? { onPlan: Boolean(t.plan), model: t.model ?? null } : { onPlan: false, model: null };
}

export function runInBackground(recordingId, work, { maxMs = MAX_RUN_MS } = {}) {
  const key = slot(recordingId);
  if (running.has(key)) return running.get(key);
  const stop = new AbortController();
  let endNow;
  const stopped = new Promise((resolve) => { endNow = (result = { ok: false, stopped: true }) => resolve(result); });
  const watchdog = setTimeout(() => {
    endNow({ ok: false, pending: true, abandoned: true, error: 'This is taking far too long here - Mullo picks it up again by itself.' });
    stop.abort(ABANDONED);
  }, maxMs);
  watchdog?.unref?.();
  const job = (async () => {
    let result;
    try {
      await takeWork(recordingId);
      result = await Promise.race([work(stop.signal), stopped]);
      if (result?.stopped && !stop.signal.aborted) await putBack(recordingId);
    } catch (err) {
      result = stop.signal.aborted ? { ok: false, stopped: true } : { ok: false, error: String(err?.message ?? err) };
    } finally {
      clearTimeout(watchdog);
      running.delete(key);
      stops.delete(key);
      markUploading(recordingId, false);
    }
    emit('job-done', { recordingId, ...result });
    return result;
  })();
  running.set(key, job);
  stops.set(key, () => { stop.abort(); endNow(); });
  emit('job-started', { recordingId });
  return job;
}

export async function stopWork(recordingId, { settleMs = STOP_SETTLE_MS } = {}) {
  const key = slot(recordingId);
  const was = running.get(key);
  stops.get(key)?.();
  const rec = await getRecording(recordingId);
  if (!rec) return { cancelling: Promise.resolve() };
  await putBack(recordingId, rec);
  const upload = rec.transcribe_job?.upload && !rec.transcribe_job.id && !rec.transcribe_job.phone ? rec.transcribe_job.upload : null;
  if (upload) stopNativeUpload(upload, rec.transcribe_job);
  const cancelling = Promise.all([
    cancelServerWork(rec).then(async (answers) => {
      await was?.catch(() => {});
      await collectFinished(recordingId, answers);
    }),
    upload ? settleStoppedUploads({ waitMs: settleMs }) : null,
  ]).then(() => {}, () => {});
  return { cancelling };
}

async function collectFinished(recordingId, answers) {
  if (!aiEngineOn()) return;
  const t = answers.find((a) => a.what === 'transcribe' && a.answer?.state === 'done');
  const s = answers.find((a) => a.what === 'summary' && a.answer?.state === 'done');
  if (t) {
    await runInBackground(recordingId, (signal) => adoptWork(recordingId, { transcribeJob: t.mark, summaryJob: null, summarise: 'chained', signal }));
  } else if (s && !(s.mark.chained && s.answer.chain === 'cancelled')) {
    await runInBackground(recordingId, (signal) => adoptWork(recordingId, { transcribeJob: null, summaryJob: s.mark, signal }));
  }
}

async function putBack(recordingId, rec = null) {
  const now = rec ?? await getRecording(recordingId);
  if (!now) return;
  const words = Boolean((await transcriptFor(recordingId))?.segments?.length);
  await updateRecording(recordingId, {
    status: words ? 'ready' : 'needs_transcript',
    ...(now.summary_job ? { summary_job: null } : {}),
    ...(now.transcribe_job ? { transcribe_job: null } : {}),
    ...(now.transcribe_wait ? { transcribe_wait: null } : {}),
  }, { reason: 'stopped by the person' });
}

const STOPPED_UPLOADS = 'echo:stopped-uploads';
const STOP_SETTLE_MS = 15_000;
const STOPPED_KEEP_MS = 2 * 24 * 3_600_000;
function stopNativeUpload(id, mark = null) {
  const list = disk.get(STOPPED_UPLOADS, []).filter((u) => u.id !== id);
  const payer = { ...(paidBy(mark) ? { by: paidBy(mark) } : {}), ...(mark?.plan ? { plan: true } : {}) };
  disk.set(STOPPED_UPLOADS, [...list, { id, at: Date.now(), ...payer }].slice(-50));
  cancelNativeUpload(id);
}
export async function settleStoppedUploads({ waitMs = 0, wait = (ms) => new Promise((r) => { setTimeout(r, ms); }), now = Date.now } = {}) {
  if (!nativeUploadAvailable()) return 0;
  const begun = now();
  for (;;) {
    const left = [];
    for (const u of disk.get(STOPPED_UPLOADS, [])) {
      const st = await nativeUploadState(u.id);
      if (st.state === 'sending' && now() - u.at < STOPPED_KEEP_MS) { left.push(u); continue; }
      const job = jobIdOf(st);
      if (job) await cancelServerJob(job, { kind: 'transcribe', onPlan: Boolean(u.plan), by: u.by ?? null });
      if (st.state !== 'unknown') forgetNativeUpload(u.id);
    }
    disk.set(STOPPED_UPLOADS, left);
    if (!left.length || now() - begun >= waitMs) return left.length;
    await wait(1000);
  }
}

export function transcribeAndSummarise(recordingId, { language, confirmed = false, onPlan = false, model = null } = {}) {
  return runInBackground(recordingId, async (signal) => {
    const res = await retranscribe(recordingId, { language, checkSilence: true, confirmed, onPlan, model, signal });
    if (res.ok || res.stopped || signal.aborted) return res;
    await dropHold(recordingId, res);
    if (res.code === CONFIRM_LONG_CODE) {
      if ((await getRecording(recordingId))?.status !== 'needs_transcript') {
        await updateRecording(recordingId, { status: 'needs_transcript' }, { reason: 'a long note - waits for the person\'s OK before using minutes' });
      }
      return res;
    }
    if (res.waiting || res.notHere) {
      if ((await getRecording(recordingId))?.status !== 'needs_transcript') await updateRecording(recordingId, { status: 'needs_transcript' });
      return res;
    }
    if (res.silent && !(await transcriptFor(recordingId))?.segments?.length) {
      const rec = await getRecording(recordingId);
      await updateRecording(recordingId, {
        status: 'needs_transcript', no_speech: true,
        ...(rec && !rec.title_edited ? { title: 'No speech heard' } : {}),
      }, { reason: 'no speech heard - not sent to the AI' });
      return { ok: true, silent: true };
    }
    if (res.code === TRIAL_LENGTH_CODE) {
      await updateRecording(recordingId, { status: 'needs_transcript', ...failed(res) }, { reason: 'too long for the free trial - not sent to the AI' });
      return res;
    }
    if (!res.silent) await updateRecording(recordingId, failed(res));
    const processed = await processRecording(recordingId);
    return { ...processed, ok: processed.ok, transcribeError: res.error, ...(res.code ? { transcribeCode: res.code } : {}), offline: res.offline };
  });
}

const COMPANY = /\b(gemini|openai|claude|anthropic|soniox|elevenlabs|whisper|chatgpt|gpt-)/i;
export function savedButLine({ title, transcribeError = null, transcribeCode = null, aiError = null }) {
  if (transcribeCode === TOO_LARGE_CODE && transcribeError) return `“${title}”: ${transcribeError}`;
  if (transcribeCode === OWN_KEY_RETRY_CODE) return `“${title}” is saved, but your own key didn’t write the transcript. Open it to see why.`;
  const reason = String(transcribeError ?? '').trim();
  if (reason && !COMPANY.test(reason)) return `“${title}” is saved. ${/[.!?]$/.test(reason) ? reason : `${reason}.`} Open it and tap Re-transcribe.`;
  return `“${title}” is saved, but Mullo’s AI didn’t answer - open it and tap Re-transcribe.`;
}

const failure = (res) => ({
  message: res.error, offline: Boolean(res.offline), pending: Boolean(res.pending), ...(res.code ? { code: res.code } : {}), ...(res.notSent ? { not_sent: true } : {}), at: new Date().toISOString(),
});
const failed = (res) => ({ transcribe_error: failure(res), ...(res.code === TRIAL_LENGTH_CODE ? { too_long_for_trial: true } : {}) });
async function dropHold(recordingId, res) {
  if (res.code === TRIAL_LENGTH_CODE) return;
  const rec = await getRecording(recordingId);
  if (!rec) return;
  const stale = (res.silent || res.waiting || res.notHere || res.code === CONFIRM_LONG_CODE) && rec.transcribe_error?.code === TRIAL_LENGTH_CODE;
  if (rec.too_long_for_trial || stale) {
    await updateRecording(recordingId, { ...(rec.too_long_for_trial ? { too_long_for_trial: null } : {}), ...(stale ? { transcribe_error: null } : {}) });
  }
}

export function retranscribeInBackground(recordingId, { language, strict = false, onPlan = false, model = null, manual = true, confirmed = false } = {}) {
  return runInBackground(recordingId, async (signal) => {
    const before = await getRecording(recordingId);
    await updateRecording(recordingId, { status: 'transcribing', ...(language ? { language } : {}) });
    const res = await retranscribe(recordingId, { language, strict, onPlan, model, manual, confirmed, signal });
    if (res.stopped || signal.aborted) return res;
    if (!res.ok) {
      await dropHold(recordingId, res);
      if (res.code === CONFIRM_LONG_CODE) {
        const was = before?.status ?? 'ready';
        await updateRecording(recordingId, { status: was === 'transcribing' ? 'needs_transcript' : was, language: before?.language ?? null });
        return res;
      }
      const phone = Boolean(res.waiting || res.notHere);
      await updateRecording(recordingId, {
        status: phone && before?.status === 'transcribing' ? 'needs_transcript' : before?.status ?? 'ready',
        ...(phone ? {} : { language: before?.language ?? null }),
        ...(res.silent || phone ? {} : failed(res)),
      });
    }
    return res;
  });
}

export async function transcribeLongNote(recordingId) {
  if (isRunning(recordingId)) return null;
  const rec = await getRecording(recordingId);
  if (!rec) return null;
  const fresh = rec.status === 'needs_transcript';
  await updateRecording(recordingId, {
    confirm_long: null, long_ok: { at: new Date().toISOString() }, ...(fresh ? { status: 'transcribing' } : {}),
  }, { reason: 'the person said yes to transcribing a long note' });
  return fresh
    ? transcribeAndSummarise(recordingId, { language: rec.language, confirmed: true, ...markChoices(rec) })
    : retranscribeInBackground(recordingId, { language: rec.language, confirmed: true, manual: true, ...markChoices(rec) });
}

export function summariseInBackground(recordingId, opts = {}) {
  return runInBackground(recordingId, (signal) => processRecording(recordingId, { ...opts, signal }));
}

export async function upgradeOfflineSummaries() {
  if (!aiEngineOn()) return 0;
  let upgraded = 0;
  for (const rec of await listRecordings()) {
    if (rec.source !== 'device' || rec.engine !== 'local' || rec.status !== 'ready' || isRunning(rec.id) || !mine(rec)) continue;
    summariseInBackground(rec.id);
    upgraded += 1;
  }
  return upgraded;
}

const waitsForPhone = (rec, { all = false } = {}) => Boolean(rec.audio_file_id && mine(rec) && (canTranscribe() || rec.transcript_only)
  && (rec.transcribe_job?.phone || (rec.transcribe_wait && (all || PHONE_WAITS.has(rec.transcribe_wait.why)
    || (rec.transcribe_wait.why === 'off' && onPhoneSwitchOn())))));

export async function resumeWaiting({ all = false } = {}) {
  let resumed = 0;
  for (const rec of await listRecordings()) {
    if (isRunning(rec.id) || !waitsForPhone(rec, { all })) continue;
    transcribeAndSummarise(rec.id, { language: rec.language });
    resumed += 1;
  }
  return resumed;
}

export async function resumeOffline() {
  if (globalThis.navigator?.onLine === false || !canTranscribe()) return 0;
  let sent = 0;
  for (const rec of await listRecordings()) {
    if (!rec.transcribe_error?.offline || rec.transcribe_error.pending || !rec.audio_file_id || rec.no_speech || rec.transcript_only) continue;
    if (isRunning(rec.id) || !mine(rec) || waitsForPhone(rec)) continue;
    const words = await transcriptFor(rec.id);
    if (words?.segments?.length && words.origin !== 'device-live') continue;
    if (rec.transcribe_job) retranscribeInBackground(rec.id, { language: rec.language, onPlan: Boolean(rec.transcribe_job.plan), model: rec.transcribe_job.model ?? null, manual: false });
    else transcribeAndSummarise(rec.id, { language: rec.language });
    sent += 1;
  }
  return sent;
}

export async function collectSummaries() {
  if (!aiEngineOn()) return 0;
  let collected = 0;
  for (const rec of await listRecordings()) {
    if (!rec.summary_job || rec.status !== 'processing' || isRunning(rec.id) || !mine(rec)) continue;
    summariseInBackground(rec.id);
    collected += 1;
  }
  return collected;
}

const SEEN_MS = 45_000;
const STALE_MS = 30 * 60_000;
const finishedAt = new Map();
const FINISHED = new Set(['done', 'failed', 'cancelled', 'gone']);
const PROGRESSING = new Set(['pending', 'queued', 'working']);
const workingNow = (rec) => rec.status === 'transcribing' || rec.status === 'processing';

function jobOf(rec) {
  const t = rec.transcribe_job;
  if (rec.status === 'transcribing' && t?.id && !t.phone) return { id: t.id, kind: 'transcribe', onPlan: Boolean(t.plan), own: Boolean(t.own), by: paidBy(t) };
  const s = rec.summary_job;
  if (rec.status === 'processing' && s?.id) return { id: s.id, kind: s.chained ? 'transcribe' : 'process', chained: Boolean(s.chained), own: Boolean(s.own), by: paidBy(s) };
  return null;
}
const deviceOnly = (rec) => Boolean(rec.transcribe_job?.phone || (rec.transcribe_job?.upload && !rec.transcribe_job.id));

const jobOver = (job, seen) => (job.chained
  ? FINISHED.has(seen.state) || !PROGRESSING.has(seen.chain?.state ?? 'none')
  : FINISHED.has(seen.state));

export async function collectNow(recordingId, { ms = 4000, onWait = null } = {}) {
  let timer;
  const work = (async () => {
    if (!aiEngineOn()) return false;
    let rec = await getRecording(recordingId);
    if (!rec || !workingNow(rec) || !mine(rec)) return false;
    const mark = rec.transcribe_job;
    if (isRunning(rec.id)) {
      const job = mark?.upload && !mark.id && !mark.phone
        ? { id: jobIdOf(await nativeUploadState(mark.upload)), kind: 'transcribe', onPlan: Boolean(mark.plan), by: paidBy(mark) }
        : jobOf(rec);
      if (!job?.id) return false;
      onWait?.();
      const seen = await peekServerJob(job.id, { kind: job.kind, onPlan: job.onPlan, by: job.by });
      if (!seen || !jobOver(job, seen)) return false;
      await running.get(slot(rec.id));
      return true;
    }
    if (mark?.upload && !mark.id && !mark.phone) {
      await adoptNativeUploads();
      rec = await getRecording(recordingId);
      if (!rec || !workingNow(rec) || isRunning(rec.id)) return false;
    }
    const job = jobOf(rec);
    if (!job) return false;
    onWait?.();
    const seen = await peekServerJob(job.id, { kind: job.kind, onPlan: job.onPlan, by: job.by });
    if (!seen || !jobOver(job, seen)) return false;
    await runInBackground(rec.id, (signal) => adoptWork(rec.id, { signal }));
    return true;
  })().catch(() => false);
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

const IDLE_MS = 60_000;
const idleAt = new Map();
const revived = new Set();
function revive(rec, key, now) {
  if (rec.status !== 'transcribing' || !rec.audio_file_id || revived.has(key) || waitsForPhone(rec)) return false;
  if (globalThis.navigator?.onLine === false || rec.transcribe_error?.offline) return false;
  if (!(canTranscribe() || rec.transcript_only)) return false;
  const first = idleAt.get(key) ?? now();
  idleAt.set(key, first);
  if (now() - first < IDLE_MS) return false;
  idleAt.delete(key);
  revived.add(key);
  transcribeAndSummarise(rec.id, { language: rec.language, ...markChoices(rec) });
  return true;
}

export async function settleWork({ now = Date.now } = {}) {
  if (!aiEngineOn()) return 0;
  let taken = 0;
  for (const rec of await listRecordings()) {
    const key = slot(rec.id);
    if (!workingNow(rec) || isRunning(rec.id)) { finishedAt.delete(key); idleAt.delete(key); continue; }
    const job = jobOf(rec);
    if (!job) {
      if (!deviceOnly(rec) && mine(rec) && revive(rec, key, now)) { taken += 1; continue; }
      if (deviceOnly(rec) || mine(rec)) continue;
      const since = Date.parse(rec.updated_at ?? '');
      if (Number.isFinite(since) && now() - since > STALE_MS) { runInBackground(rec.id, (signal) => adoptWork(rec.id, { signal })); taken += 1; }
      continue;
    }
    if (job.own && !mine(rec)) continue;
    const seen = await peekServerJob(job.id, { kind: job.kind, onPlan: job.onPlan, by: job.by });
    if (!seen) continue;
    if (!jobOver(job, seen)) { finishedAt.delete(key); continue; }
    if (!mine(rec)) {
      const first = finishedAt.get(key) ?? now();
      finishedAt.set(key, first);
      if (now() - first < SEEN_MS) continue;
      const since = Date.parse(rec.updated_at ?? '');
      if (seen.state === 'gone' && !(Number.isFinite(since) && now() - since > STALE_MS)) continue;
    }
    finishedAt.delete(key);
    runInBackground(rec.id, (signal) => adoptWork(rec.id, { signal }));
    taken += 1;
  }
  return taken;
}

export async function anyWaitingForPhone() {
  return (await listRecordings()).some((rec) => waitsForPhone(rec));
}

const jobIdOf = (u) => {
  if (u?.state !== 'done' || !(Number(u.status) >= 200 && Number(u.status) < 300)) return null;
  try { const job = JSON.parse(u.body ?? '')?.job; return typeof job === 'string' && job ? job : null; } catch { return null; }
};
export async function adoptNativeUploads({ now = Date.now, keep = [] } = {}) {
  if (!nativeUploadAvailable()) return 0;
  await settleStoppedUploads();
  const uploads = new Map((await nativeUploads()).map((u) => [u.id, u]));
  const claimed = new Set();
  let adopted = 0;
  for (const rec of await listRecordings()) {
    const mark = rec.transcribe_job;
    if (!mark?.upload || mark.id || mark.phone) continue;
    claimed.add(mark.upload);
    if (!mine(rec) || isRunning(rec.id)) continue;
    const u = uploads.get(mark.upload);
    if (u?.state === 'sending') continue;
    const job = jobIdOf(u);
    const { upload, ...rest } = mark;
    await updateRecording(rec.id, { transcribe_job: job ? { ...rest, id: job } : null });
    if (job) adopted += 1;
    if (u) forgetNativeUpload(upload);
  }
  for (const u of uploads.values()) if (!claimed.has(u.id) && u.state !== 'sending' && !young(u, now) && !keep.includes(u.id)) forgetNativeUpload(u.id);
  return adopted;
}
const YOUNG_S = 10 * 60;
const young = (u, now) => Number(u.at) > 0 && now() / 1000 - Number(u.at) < YOUNG_S;

export async function resumePending({ keep = [] } = {}) {
  await adoptNativeUploads({ keep }).catch((err) => console.warn('Uploads:', err?.message ?? err));
  let resumed = 0;
  for (const rec of await listRecordings()) {
    if (!mine(rec)) continue;
    if (rec.ai_waiting && !isRunning(rec.id) && canTranscribe()) {
      await updateRecording(rec.id, { ai_waiting: null });
      if (!rec.audio_file_id || rec.no_speech) continue;
      transcribeAndSummarise(rec.id, { language: rec.language, ...markChoices(rec) });
      resumed += 1;
    } else if (rec.too_long_for_trial) {
      if (isRunning(rec.id) || !canTranscribe() || !rec.audio_file_id || (await stillTooLong(rec))) continue;
      transcribeAndSummarise(rec.id, { language: rec.language, ...markChoices(rec) });
      resumed += 1;
    } else if (rec.status === 'transcribing' && rec.audio_file_id && (canTranscribe() || rec.transcript_only)) {
      transcribeAndSummarise(rec.id, { language: rec.language, ...markChoices(rec) });
      resumed += 1;
    } else if (waitsForPhone(rec)) {
      if (!isRunning(rec.id)) transcribeAndSummarise(rec.id, { language: rec.language });
    } else if (rec.transcribe_job && rec.audio_file_id && canTranscribe()) {
      retranscribeInBackground(rec.id, { language: rec.language, onPlan: Boolean(rec.transcribe_job.plan), model: rec.transcribe_job.model ?? null, manual: false });
      resumed += 1;
    } else if (rec.status === 'transcribing' || rec.status === 'processing') {
      summariseInBackground(rec.id);
      resumed += 1;
    }
  }
  return resumed;
}
