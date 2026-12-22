import { getRecording, updateRecording, speakerName } from './recordings.js';
import { transcriptFor, saveTranscript, applyCut } from './transcripts.js';
import { replaceExtracted } from './actions.js';
import { tagsToSend } from './folders.js';
import { localEngine, titleFor } from './engines/local.js';
import { onPhoneRoute, onPhoneSwitchOn, transcribeOnPhone } from './engines/phone.js';
import { ABANDONED } from './engines/remote.js';
import { ELEVEN_OWN_MAX_MS } from '../core/own-ai.js';
import { localDate } from '../core/dates.js';
import { audioBlob } from '../core/files.js';
import { getSettings, transcriptTarget, memoryToSend } from '../core/settings.js';
import { AUTO, englishName } from '../core/languages.js';
import { engineTemplate, formatFor } from './formats.js';
import { ownWordsApplies, ownWordsSummary } from './short-notes.js';
import { applyFixes, fixesAsVocabulary } from './corrections.js';
import { knownPlan, trialCapMs, trialLengthText, TRIAL_LENGTH_CODE } from '../core/ai-plan.js';
import { mulloAccount } from '../core/account.js';
import { TOO_LARGE_CODE, MAX_JOB_AUDIO_BYTES } from '../core/transcribe-limits.js';
import { needsLongYes, confirmCapMs, CONFIRM_LONG_CODE, longAskText } from '../core/long-note.js';
import { forgetNativeUpload } from '../core/native-upload.js';
import { markUploading, recalledSpeech } from './uploads.js';
import { newId } from '../core/ids.js';
import { partialOf, resultPatch } from './note-rows.js';
const TALK_TEMPLATES = ['meeting', 'call'];

let remoteEngine = null;
export function useRemoteEngine(engine) { remoteEngine = engine; }
const abandoned = (signal) => signal?.reason === ABANDONED;
export async function aiAccount() { return remoteEngine?.me ? remoteEngine.me() : null; }
export async function billingPortal() {
  if (!remoteEngine?.portal) throw new Error('Payments are managed in the Mullo app.');
  return remoteEngine.portal();
}

export async function ownTranscribeModels(pick) {
  if (!remoteEngine?.ownModels) throw new Error('This needs Mullo\'s server.');
  return remoteEngine.ownModels('transcribe', pick);
}
export async function ownSummaryModels(pick) {
  if (!remoteEngine?.ownModels) throw new Error('This needs Mullo\'s server.');
  return remoteEngine.ownModels('summary', pick);
}

let aiGate = () => true;
export function useAiGate(fn) { aiGate = fn; }

let speechCheck = null;
export function useSpeechCheck(fn) { speechCheck = fn; }

export const canTranscribe = () => Boolean(remoteEngine?.transcribe && aiGate('transcribe'));
export const aiEngineOn = () => Boolean(remoteEngine?.process && aiGate('process'));
export const ownTranscriber = () => (remoteEngine?.paysOwn ? { provider: remoteEngine.transcribeProvider ?? null } : null);

export const transcriptOnlyOn = () => onPhoneSwitchOn() && getSettings().transcriptOnly === true;
export const ownWordsOn = (settings = getSettings()) => settings.shortNotesOwnWords !== false;
export const watchAiOpen = () => canTranscribe() && getSettings().transcriptOnly !== true;
const mayTranscribe = (rec) => canTranscribe() || Boolean(rec?.transcript_only);

export function trialCapHere({ onPlan = false } = {}) {
  if (remoteEngine?.paysOwn && !onPlan) return null;
  if (onPhoneSwitchOn()) return null;
  return trialCapMs(knownPlan(mulloAccount().user()?.id));
}

export function trialLengthHold(rec, { onPlan = false } = {}) {
  const cap = trialCapHere({ onPlan });
  return cap !== null && rec?.duration_ms > cap ? trialLengthText(cap / 60_000) : null;
}

export function longHoldHere(rec, { onPlan = false } = {}) {
  if (remoteEngine?.paysOwn && !onPlan) return null;
  if (onPhoneSwitchOn()) return null;
  return needsLongYes({ durationMs: rec?.duration_ms, plan: knownPlan(mulloAccount().user()?.id) });
}
export function longAskHere(rec) {
  return longAskText({ durationMs: rec?.duration_ms, plan: knownPlan(mulloAccount().user()?.id) });
}
export function longCapHere() {
  if (remoteEngine?.paysOwn) return null;
  if (onPhoneSwitchOn()) return null;
  return confirmCapMs(knownPlan(mulloAccount().user()?.id));
}

export function watchLimitsHere(settings = getSettings()) {
  const here = onPhoneSwitchOn();
  const eleven = !here && Boolean(remoteEngine?.paysOwn) && remoteEngine.transcribeProvider === 'elevenlabs';
  const long = longCapHere();
  const spoken = settings.listen === AUTO ? null : settings.listen ?? null;
  const refusal = !here && typeof remoteEngine?.ownRefusal === 'function'
    ? remoteEngine.ownRefusal({ language: spoken, target: transcriptTarget(settings, settings.listen) }) : null;
  return {
    ai_open: watchAiOpen(),
    confirm_long_minutes: eleven ? Math.floor(ELEVEN_OWN_MAX_MS / 60_000) : long ? Math.floor(long / 60_000) : 0,
    leave_to_app: Boolean(refusal),
  };
}

function routeOf(lang, target) {
  const settings = getSettings();
  const spoken = lang === AUTO ? null : lang;
  const outLang = target === undefined ? transcriptTarget(settings, lang) : target;
  return { settings, spoken, outLang, route: onPhoneRoute(spoken, outLang) };
}

export async function stillTooLong(rec) {
  if (!trialLengthHold(rec)) return false;
  return !(await routeOf(rec.language ?? null).route);
}

export async function retranscribe(recordingId, { language, target, checkSilence = false, strict = false, onPlan = false, model = null, manual = false, confirmed = false, signal = null } = {}) {
  const rec = await getRecording(recordingId);
  if (!mayTranscribe(rec)) return { ok: false, error: 'Re-transcribing needs the AI engine (the bridge is off).' };
  if (!rec?.audio_file_id) return { ok: false, error: 'This recording has no audio on this device.' };
  const blob = await audioBlob(rec.audio_file_id);
  if (!blob) return { ok: false, error: 'The audio for this recording is missing on this device.' };
  const lang = language ?? rec.language ?? null;
  const { settings, spoken, outLang, route: routing } = routeOf(lang, target);
  const route = await routing;
  if (rec.transcript_only && !route && !(manual && canTranscribe())) {
    if (rec.transcribe_wait?.why !== 'off') await updateRecording(rec.id, { transcribe_wait: { why: 'off', at: new Date().toISOString() } });
    return { ok: false, notHere: 'off' };
  }
  const held = route ? null : trialLengthHold(rec, { onPlan });
  if (held) return { ok: false, code: TRIAL_LENGTH_CODE, error: held };

  const waiting = rec.transcribe_job?.phone ? null : rec.transcribe_job;
  const same = Boolean(waiting) && waiting.language === (spoken ?? null) && waiting.target === (outLang ?? null) && Boolean(waiting.plan) === onPlan
    && (waiting.model ?? null) === (model ?? null);

  const inFlight = same && Boolean(waiting.id || waiting.upload);
  if (!route && !confirmed && !inFlight && !(rec.long_ok && !manual) && blob.size <= MAX_JOB_AUDIO_BYTES) {
    const ask = longHoldHere(rec, { onPlan });
    if (ask) {
      const fresh = !rec.confirm_long;
      if (fresh || rec.confirm_long.minutes !== ask.minutes) await updateRecording(rec.id, { confirm_long: { minutes: ask.minutes, at: new Date().toISOString() } });
      return { ok: false, code: CONFIRM_LONG_CODE, confirmLong: { ...ask, fresh }, error: longAskHere(rec) };
    }
  }

  const sentAtStop = same && waiting.stop === true;
  let speech = sentAtStop ? recalledSpeech(rec.id) : null;
  if (checkSilence && speechCheck && !sentAtStop) {
    const { ranges, ...check } = await speechCheck(blob, { durationMs: rec.duration_ms, watch: rec.source === 'watch' });
    if (check.checked) await updateRecording(rec.id, { audio_check: check });
    if (!check.speech) return { ok: false, silent: true, error: 'No speech was heard - nothing was sent to the AI.' };
    if (check.checked && Array.isArray(ranges) && check.audioMs > 0) speech = { ranges, duration_ms: check.audioMs };
  }

  if (route) return onThisPhone(rec, blob, route, { lang, spoken, outLang, manual, signal });
  if (signal?.aborted) return STOPPED;
  const resume = same && waiting.id ? waiting.id : null;
  const resumeUpload = same && !waiting.id && waiting.upload ? waiting.upload : null;
  if (waiting?.upload && !waiting.id && !resumeUpload) forgetNativeUpload(waiting.upload);
  const cut = (await transcriptFor(rec.id))?.cut ?? null;
  const then = resume || resumeUpload ? null : chainAsk(rec, settings, { cut });
  const sentThen = resume || resumeUpload ? waiting.then ?? null : then ? { template: rec.template ?? 'general', write: then.write } : null;
  const jobMark = (by) => ({ language: spoken ?? null, target: outLang ?? null, ...(onPlan ? { plan: true } : {}), ...(model ? { model } : {}), ...(sentThen ? { then: sentThen } : {}), ...payerMarks(by ?? remoteEngine?.payer?.('transcribe', { onPlan })), at: new Date().toISOString() });
  const chosen = Boolean(onPlan || model);
  const choiceMark = () => ({ language: spoken ?? null, target: outLang ?? null, ...(onPlan ? { plan: true } : {}), ...(model ? { model } : {}), at: new Date().toISOString() });
  if (chosen && !resume && !resumeUpload) {
    await updateRecording(rec.id, { transcribe_job: choiceMark(), ...(confirmed && !rec.long_ok ? { long_ok: { at: new Date().toISOString() } } : {}) });
    if (signal?.aborted) {
      if (!abandoned(signal)) await updateRecording(rec.id, { transcribe_job: null });
      return STOPPED;
    }
  }
  let started = null;
  let handed = resumeUpload;
  let out = null;
  try {
    out = await remoteEngine.transcribe(blob, {
      language: spoken, target: outLang, vocabulary: [...fixesAsVocabulary(rec.transcript_fixes), ...(settings.vocabulary ?? [])].slice(0, 60), durationMs: rec.duration_ms,
      ...(speech ? { speech } : {}),
      keep: settings.serverKeep,
      ...(strict && spoken ? { strict: true } : {}),
      ...(TALK_TEMPLATES.includes(rec.template) ? { talk: true } : {}),
      ...(onPlan ? { onPlan: true } : {}),
      ...(model ? { model } : {}),
      ...(then ? { then } : {}),
      ...(tellNote(rec, { cut, fresh: !(resume || resumeUpload) }) ? { note: rec.id } : {}),
      job: {
        resume,
        signal,
        ...(resume || resumeUpload ? { by: waiting.by ?? null, ...(typeof waiting.own === 'boolean' ? { own: waiting.own } : {}) } : {}),
        ...(resumeUpload ? { upload: resumeUpload } : {}),
        sending: (on) => markUploading(rec.id, on),
        handed: async (uploadId, { by } = {}) => {
          handed = uploadId;
          await updateRecording(rec.id, { transcribe_job: { upload: uploadId, ...jobMark(by) } });
        },
        uploadGone: async () => {
          if (!handed) return;
          handed = null;
          await updateRecording(rec.id, { transcribe_job: chosen ? choiceMark() : null });
        },
        started: async (id, { by } = {}) => {
          started = id;
          await updateRecording(rec.id, { transcribe_job: { id, ...jobMark(by) } });
        },
      },
    });
  } catch (err) {
    if (err?.stopped || signal?.aborted) {
      if (chosen && !started && !handed && !abandoned(signal) && (await getRecording(rec.id))?.transcribe_job) await updateRecording(rec.id, { transcribe_job: null });
      markUploading(rec.id, false);
      return STOPPED;
    }
    const uploadOver = !started && Boolean(handed) && !err.pending;
    if ((uploadOver || (!err.offline && !err.pending)) && (started || handed || chosen || rec.transcribe_job)) await updateRecording(rec.id, { transcribe_job: null });
    markUploading(rec.id, false);
    return {
      ok: false, offline: Boolean(err.offline), pending: Boolean(err.pending), ...(err.code ? { code: err.code } : {}),
      ...(err.notSent && err.code ? { notSent: true } : {}),
      error: err.offline || err.code === TRIAL_LENGTH_CODE || err.code === TOO_LARGE_CODE ? err.message : `Could not transcribe: ${err.message}`,
    };
  }
  if (signal?.aborted) return STOPPED;
  if (await takenOver(rec)) return TAKEN_OVER;
  if (started || handed || chosen || rec.transcribe_job) await updateRecording(rec.id, { transcribe_job: null });
  return afterTranscript(rec, out, { lang, spoken, outLang, sentThen, onPlan, by: out?.by ?? null, settings, cut, signal });
}

function payerMarks(by) {
  return by ? { by, ...(by !== 'plan' ? { own: true } : {}) } : {};
}

const TAKEN_OVER = Object.freeze({ ok: true, takenOver: true });
async function takenOver(rec) {
  if (!rec?.work_device) return false;
  const now = await getRecording(rec.id);
  return Boolean(now?.work_device) && now.work_device !== rec.work_device;
}

async function afterTranscript(rec, out, { lang, spoken, outLang, sentThen, onPlan, by = null, settings, cut, signal, summarise = true }) {
  if (out?.wrongLanguage) {
    releaseJob(out.job, settings, onPlan, 'transcribe', by);
    const name = englishName(outLang ?? spoken) ?? 'that language';
    return { ok: false, error: `The AI couldn't write this in ${name} - the old transcript is kept. If it was another language, try Auto.` };
  }
  if (!out?.segments?.length) {
    releaseJob(out?.job, settings, onPlan, 'transcribe', by);
    return { ok: false, error: 'No speech was heard in this recording - the old transcript is kept.' };
  }

  const written = outLang ?? spoken;
  const fixed = outLang && outLang !== rec.language ? out.segments : applyFixes(out.segments, rec.transcript_fixes);
  const segments = applyCut(fixed, cut);
  await saveTranscript(rec.id, segments, {
    language: written, origin: out.engine ?? 'ai',
    reason: `re-transcribed (${lang ?? 'auto'}${outLang ? ` → ${outLang}` : ''})`,
  });
  const chained = summarise && out.job && !cut && chainFits(await getRecording(rec.id), sentThen, out.chain) ? out.job : null;
  if (!chained) releaseJob(out.job, settings, onPlan, 'transcribe', by);
  if (lang !== rec.language) await updateRecording(rec.id, { language: lang });
  if (rec.no_speech) await updateRecording(rec.id, { no_speech: false });
  if (rec.transcribe_error || rec.too_long_for_trial) await updateRecording(rec.id, { transcribe_error: null, ...(rec.too_long_for_trial ? { too_long_for_trial: null } : {}) });
  if (rec.job_lost) await updateRecording(rec.id, { job_lost: null });
  if (rec.confirm_long) await updateRecording(rec.id, { confirm_long: null });
  if (rec.transcribe_wait || rec.transcribed_on) await updateRecording(rec.id, { transcribe_wait: null, transcribed_on: null });
  if (rec.transcript_only) await updateRecording(rec.id, { transcript_only: null });
  const partial = partialOf(out.partial);
  if (partial || rec.transcript_partial) await updateRecording(rec.id, { transcript_partial: partial });
  if (summarise !== true && !chained) {
    await updateRecording(rec.id, { status: 'ready' }, { reason: 'the transcript was already written when stopped' });
    return { ok: true, segments: out.segments.length, ...(partial ? { partial } : {}) };
  }
  const processed = await processRecording(rec.id, summarise === true ? { chained, signal } : { adopt: { id: chained, chained: true }, signal });
  if (processed.stopped) return STOPPED;
  if (processed.pending) return { ok: true, pending: true, segments: out.segments.length, ...(partial ? { partial } : {}) };
  return { ok: processed.ok, error: processed.error, segments: out.segments.length, ...(partial ? { partial } : {}) };
}

const STOPPED = Object.freeze({ ok: false, stopped: true });

export const PHONE_TRIES = 3;
export const PHONE_WAITS = new Set(['battery', 'hot', 'download', 'failed']);

async function onThisPhone(rec, blob, route, { lang, spoken, outLang, manual, signal = null }) {
  const at = () => new Date().toISOString();
  const tries = manual ? 0 : rec.transcribe_wait?.tries ?? 0;
  const phoneJob = rec.transcribe_job?.phone ? rec.transcribe_job : null;
  if (rec.transcribe_job && !phoneJob) await updateRecording(rec.id, { transcribe_job: null });
  const waitFor = async (why, patch = {}) => {
    const same = rec.transcribe_wait?.why === why && (rec.transcribe_wait.tries ?? 0) === tries;
    if (!same || Object.keys(patch).length) {
      await updateRecording(rec.id, { ...patch, ...(same ? {} : { transcribe_wait: { why, at: at(), ...(tries ? { tries } : {}) } }) });
    }
  };
  if (route.no || (route.wait && !phoneJob)) {
    const why = route.no ?? route.wait;
    await waitFor(why, rec.transcribe_error ? { transcribe_error: null } : {});
    return route.no ? { ok: false, notHere: why } : { ok: false, waiting: why };
  }
  let out;
  try {
    out = await transcribeOnPhone(blob, {
      language: spoken,
      id: phoneJob && phoneJob.language === (spoken ?? null) ? phoneJob.id : null,
      collectOnly: route.wait ?? null,
      onStarted: (id) => updateRecording(rec.id, { transcribe_job: { phone: true, id, language: spoken ?? null, at: at() } }),
    });
  } catch (err) {
    if (signal?.aborted) return STOPPED;
    if (err.wait) {
      await waitFor(err.wait, err.id === null ? { transcribe_job: null } : {});
      return { ok: false, waiting: err.wait };
    }
    const n = tries + 1;
    const why = n >= PHONE_TRIES ? 'gave_up' : 'failed';
    await updateRecording(rec.id, { transcribe_job: null, transcribe_wait: { why, at: at(), tries: n } });
    return why === 'gave_up' ? { ok: false, notHere: why } : { ok: false, waiting: why };
  }
  if (signal?.aborted) return STOPPED;
  await updateRecording(rec.id, { transcribe_job: null, transcribe_wait: null });
  if (!out.segments.length) return { ok: false, silent: true, error: 'No speech was heard in this recording - the old transcript is kept.' };
  const cut = (await transcriptFor(rec.id))?.cut ?? null;
  await saveTranscript(rec.id, applyCut(applyFixes(out.segments, rec.transcript_fixes), cut), {
    language: spoken, origin: 'phone', reason: `transcribed on this phone (${lang})`,
  });
  await updateRecording(rec.id, {
    transcribed_on: 'phone',
    ...(lang !== rec.language ? { language: lang } : {}),
    ...(rec.no_speech ? { no_speech: false } : {}),
    ...(rec.transcribe_error ? { transcribe_error: null } : {}),
    ...(rec.too_long_for_trial ? { too_long_for_trial: null } : {}),
    ...(rec.confirm_long ? { confirm_long: null } : {}),
    ...(rec.transcript_partial ? { transcript_partial: null } : {}),
  });
  const processed = await processRecording(rec.id, { signal });
  if (processed.stopped) return STOPPED;
  return { ok: processed.ok, error: processed.error, segments: out.segments.length };
}

export async function stopUploadChoices({ noteId, language = null, template = 'general' } = {}) {
  if (!remoteEngine?.stopUploadChoices || !canTranscribe() || onPhoneSwitchOn() || transcriptOnlyOn()) return null;
  const settings = getSettings();
  const spoken = language === AUTO ? null : language;
  const outLang = transcriptTarget(settings, language);
  const tpl = template ?? 'general';
  const then = chainAsk({ id: noteId, template: tpl }, settings);
  const choices = await remoteEngine.stopUploadChoices({
    language: spoken, target: outLang, vocabulary: (settings.vocabulary ?? []).slice(0, 60), keep: settings.serverKeep,
    talk: TALK_TEMPLATES.includes(tpl), then,
    ...(tellNote({ id: noteId }) ? { note: noteId } : {}),
  });
  if (!choices) return null;
  const caps = [choices.max_ms, trialCapHere(), longCapHere()].filter((n) => Number.isFinite(n) && n > 0);
  const { by = null, ...prefs } = choices;
  return {
    prefs: { ...prefs, max_ms: caps.length ? Math.min(...caps) : null },
    mark: { language: spoken ?? null, target: outLang ?? null, ...(then ? { then: { template: tpl, write: then.write } } : {}), ...payerMarks(by) },
  };
}

const tellNote = (rec, { cut = null, fresh = true } = {}) => Boolean(fresh && rec?.id && aiEngineOn() && remoteEngine?.summaryIsTheirs && !cut);

export function chainAsk(rec, settings = getSettings(), { cut = null } = {}) {
  if (!aiEngineOn() || remoteEngine?.summaryIsTheirs || cut) return null;
  if (rec.transcript_fixes?.length || Object.values(rec.speakers ?? {}).some(Boolean)) return null;
  const template = rec.template ?? 'general';
  const memory = memoryToSend(settings);
  return { template: engineTemplate(template), today: localDate(), write: rec.summary_language ?? null, vocabulary: settings.vocabulary ?? [], ...(ownWordsOn(settings) ? { ownWords: true } : {}), ...(memory.length ? { memory } : {}), ...(rec.corrections?.length ? { corrections: rec.corrections } : {}), ...(rec.pauses?.length ? { pauses: rec.pauses } : {}), ...(tagsToSend().length ? { tags: tagsToSend() } : {}), note: rec.id };
}

export function chainFits(rec, sent, chain) {
  if (!sent || !chain || chain.state === 'failed' || chain.state === 'skipped' || chain.state === 'cancelled') return false;
  if (rec.transcript_fixes?.length || Object.values(rec.speakers ?? {}).some(Boolean)) return false;
  return (rec.template ?? 'general') === sent.template && (rec.summary_language ?? null) === (sent.write ?? null);
}

export { partialOf };

function releaseJob(job, settings, onPlan = false, kind = 'transcribe', by = null) {
  if (job && settings.serverKeep === 'collected' && typeof remoteEngine?.release === 'function') {
    remoteEngine.release(job, { onPlan, kind, ...(by ? { by } : {}) }).catch(() => {});
  }
}
export const paidBy = (mark) => mark?.by ?? (mark?.chained ? 'plan' : null);

export function cancelServerJob(id, { kind = 'transcribe', onPlan = false, by = null } = {}) {
  if (!id || typeof remoteEngine?.cancel !== 'function') return Promise.resolve(null);
  return remoteEngine.cancel(id, { kind, onPlan, ...(by ? { by } : {}) }).catch(() => null);
}
export function cancelServerWork(rec) {
  const calls = [];
  const t = rec?.transcribe_job;
  if (t?.id && !t.phone) calls.push(cancelServerJob(t.id, { kind: 'transcribe', onPlan: Boolean(t.plan), by: paidBy(t) }).then((answer) => ({ what: 'transcribe', mark: t, answer })));
  const s = rec?.summary_job;
  if (s?.id && s.id !== t?.id) calls.push(cancelServerJob(s.id, { kind: s.chained ? 'transcribe' : 'process', by: paidBy(s) }).then((answer) => ({ what: 'summary', mark: s, answer })));
  return Promise.all(calls);
}

export function peekServerJob(id, { kind = 'transcribe', onPlan = false, by = null } = {}) {
  if (!id || typeof remoteEngine?.peek !== 'function') return Promise.resolve(null);
  return remoteEngine.peek(id, { kind, onPlan, ...(by ? { by } : {}) }).catch(() => null);
}

export async function adoptWork(recordingId, { transcribeJob, summaryJob, summarise = true, signal = null } = {}) {
  const rec = await getRecording(recordingId);
  if (!rec) return { ok: false, error: 'Recording not found' };
  if (typeof remoteEngine?.collectJob !== 'function') return { ok: false, error: 'This needs Mullo\'s server.' };
  const t = transcribeJob === undefined ? rec.transcribe_job : transcribeJob;
  const s = summaryJob === undefined ? rec.summary_job : summaryJob;
  if (t?.id && !t.phone) {
    let out = null;
    try {
      out = await remoteEngine.collectJob(t.id, { onPlan: Boolean(t.plan), signal, ...(paidBy(t) ? { by: paidBy(t) } : {}), ...(typeof t.own === 'boolean' ? { own: t.own } : {}) });
    } catch (err) {
      if (err?.stopped || signal?.aborted) return STOPPED;
      if (err?.offline || err?.pending) return { ok: false, pending: true, error: err.message };
    }
    if (signal?.aborted) return STOPPED;
    if (await takenOver(rec)) return TAKEN_OVER;
    if (rec.transcribe_job) await updateRecording(rec.id, { transcribe_job: null });
    if (!out) return lost(rec, 'transcript');
    const cut = (await transcriptFor(rec.id))?.cut ?? null;
    return afterTranscript(rec, out, {
      lang: rec.language ?? null, spoken: t.language ?? null, outLang: t.target ?? null, sentThen: t.then ?? null,
      onPlan: Boolean(t.plan), by: out.by ?? paidBy(t), settings: getSettings(), cut, signal, summarise,
    });
  }
  if (s?.id) return processRecording(recordingId, { adopt: s, signal });
  return lost(rec, rec.status === 'transcribing' ? 'transcript' : 'summary');
}

async function lost(rec, what) {
  const now = (await getRecording(rec.id)) ?? rec;
  const words = Boolean((await transcriptFor(rec.id))?.segments?.length);
  const at = new Date().toISOString();
  await updateRecording(rec.id, {
    status: words ? 'ready' : 'needs_transcript',
    ...(now.transcribe_job ? { transcribe_job: null } : {}),
    ...(now.summary_job ? { summary_job: null } : {}),
    ...(what === 'transcript'
      ? { transcribe_error: { message: 'The transcription didn’t finish. Tap Re-transcribe to send it again.', offline: false, pending: false, at } }
      : { job_lost: { what, at } }),
  }, { reason: `the ${what} didn't finish` });
  return { ok: false, lost: what, error: what === 'transcript' ? 'The transcription didn’t finish.' : 'The summary didn’t finish.' };
}

async function runEngine({ segments, template, language, today, model = null, write = null, job = null, pauses = null, corrections = null }) {
  if (job?.signal?.aborted) return { stopped: true };
  let aiError = null;
  if (aiEngineOn()) {
    try {
      const settings = getSettings();
      const { vocabulary, serverKeep } = settings;
      return { ...(await remoteEngine.process({ segments, template: engineTemplate(template), language, today, vocabulary, memory: memoryToSend(settings), corrections, model, write, job, keep: serverKeep ?? null, pauses, tags: tagsToSend(), ownWords: ownWordsOn(settings) })), engine: remoteEngine.id, aiError: null };
    } catch (err) {
      if (err?.stopped || job?.signal?.aborted) return { stopped: true };
      aiError = String(err?.message ?? err);
      if (err?.pending) return { pending: true, aiError };
      if (err?.gone || job?.collectOnly) return { gone: true, aiError };
      console.warn('AI engine failed - falling back to the local engine', err);
    }
  }
  const sections = localEngine.sectionize(segments);
  const actions = localEngine.extractActions(segments, { today });
  const own = ownWordsApplies({ ownWords: ownWordsOn(), segments, write });
  return {
    engine: localEngine.id,
    aiError,
    sections,
    actions,
    summary: own ? ownWordsSummary(formatFor(template), segments, actions) : localEngine.summarize(formatFor(template), segments, sections, actions),
    title: localEngine.titleFor(segments),
  };
}

export async function processRecording(recordingId, { template, model = null, keepSummary = false, write, chained = null, summarize = false, signal = null, adopt = null } = {}) {
  let rec = await getRecording(recordingId);
  if (!rec) return { ok: false, error: 'Recording not found' };
  if (signal?.aborted) return STOPPED;
  if (rec.transcript_only) {
    if (!summarize) return transcriptOnly(rec);
    if (!aiEngineOn()) return { ok: false, error: 'Summaries come with a Mullo plan.' };
    await updateRecording(rec.id, { transcript_only: null }, { reason: 'summarize this one' });
    rec = await getRecording(recordingId);
  }
  const transcript = await transcriptFor(recordingId);
  const segments = (transcript?.segments ?? []).map((s) => ({ ...s, speaker: speakerName(rec, s.speaker) }));
  const chosen = template ?? rec.template ?? 'general';
  const writeIn = write === undefined ? rec.summary_language ?? null : write || null;
  const remember = write === undefined ? {} : { summary_language: writeIn };

  if (!segments.length) {
    await updateRecording(rec.id, { status: 'needs_transcript', template: chosen, ...remember });
    return { ok: true, status: 'needs_transcript' };
  }
  if (adopt && !aiEngineOn()) return { ok: false, pending: true, error: 'Mullo\'s AI is off on this device.' };

  await updateRecording(rec.id, { status: 'processing', template: chosen, ...remember });
  const ask = { from: transcript.updated_at ?? null, template: chosen, model: model ?? null, write: writeIn ?? null };
  const waiting = rec.summary_job;
  const same = waiting && ['from', 'template', 'model', 'write'].every((k) => (waiting[k] ?? null) === ask[k]);
  const chainId = adopt ? (adopt.chained ? adopt.id : null)
    : chained && !model && write === undefined && template === undefined ? chained : same && waiting.chained ? waiting.id : null;
  if (chainId && !adopt && !(same && waiting.chained)) await updateRecording(rec.id, { summary_job: { id: chainId, chained: true, ...ask, at: new Date().toISOString() } });
  const resume = adopt ? (adopt.chained ? null : adopt.id) : same && !waiting.chained ? waiting.id : null;
  const resumed = resume ? adopt ?? waiting : null;
  const resumeBy = paidBy(resumed);
  let started = false;
  const job = {
    resume,
    signal,
    chained: chainId,
    ...(resumeBy ? { by: resumeBy } : {}),
    ...(typeof resumed?.own === 'boolean' ? { own: resumed.own } : {}),
    ...(adopt ? { collectOnly: true } : {}),
    started: async (id, { by } = {}) => {
      started = true;
      await updateRecording(rec.id, { summary_job: { id, ...ask, ...payerMarks(by ?? remoteEngine?.payer?.('process')), at: new Date().toISOString() } });
    },
  };
  try {
    const out = await runEngine({
      segments, template: chosen, language: transcript.language ?? rec.language, today: localDate(), model, write: writeIn, job,
      pauses: rec.pauses ?? null,
      corrections: rec.corrections ?? null,
    });
    if (out.stopped || signal?.aborted) return STOPPED;
    if (out.pending) return { ok: false, pending: true, error: out.aiError };
    if (await takenOver(rec)) return TAKEN_OVER;
    if (out.gone) return lost(rec, 'summary');
    if (started || rec.summary_job || chainId) await updateRecording(rec.id, { summary_job: null });
    if (chainId) releaseJob(chainId, getSettings(), false, 'transcribe', 'plan');
    if (out.job && !out.chained) releaseJob(out.job, getSettings(), false, 'process', out.by ?? null);
    if (out.engine === localEngine.id && out.aiError && rec.summary && rec.engine && rec.engine !== localEngine.id) {
      await updateRecording(rec.id, {
        status: 'ready', template: rec.template ?? chosen,
        ...(write === undefined ? {} : { summary_language: rec.summary_language ?? null }),
      });
      return { ok: false, error: `The AI didn't answer (${out.aiError}). Your summary is unchanged; try again.` };
    }
    return await saveEngineResult(rec, out, { keepSummary });
  } catch (err) {
    if (signal?.aborted) return STOPPED;
    await updateRecording(rec.id, { status: 'failed', error: String(err.message ?? err) });
    return { ok: false, error: 'Processing failed - the transcript is safe; try again.' };
  }
}

async function transcriptOnly(rec) {
  const segments = (await transcriptFor(rec.id))?.segments ?? [];
  if (!segments.length) {
    if (rec.status !== 'needs_transcript') await updateRecording(rec.id, { status: 'needs_transcript' });
    return { ok: true, status: 'needs_transcript', transcriptOnly: true };
  }
  const title = !rec.title_edited && (rec.source === 'device' || rec.source === 'watch') ? titleFor(segments) : null;
  await updateRecording(rec.id, {
    status: 'ready', processed_at: new Date().toISOString(), ...(title ? { title } : {}),
  }, { reason: 'transcript only (no AI)' });
  return { ok: true, status: 'ready', actions: 0, aiError: null, transcriptOnly: true };
}

async function saveEngineResult(rec, out, { keepSummary = false } = {}) {
  const run = typeof out.job === 'string' && out.job ? out.job : newId();
  await replaceExtracted(rec.id, out.actions ?? [], { engine: out.engine, run });
  const patch = resultPatch(rec, out, { run, at: new Date().toISOString(), keepSummary });
  await updateRecording(rec.id, patch, { reason: `processed (${out.engine})` });
  if (out.engine !== localEngine.id) afterSummary(rec.id, { first: !rec.summary || rec.engine === localEngine.id });
  return { ok: true, status: 'ready', actions: out.actions?.length ?? 0, aiError: out.aiError ?? null };
}

let afterSummary = () => {};
export function useAfterSummary(fn) { afterSummary = fn; }

export async function applyPrepared(recordingId, processed) {
  const rec = await getRecording(recordingId);
  if (!rec) return { ok: false, error: 'Recording not found' };
  return saveEngineResult(rec, { ...processed, engine: 'remote', aiError: null });
}
