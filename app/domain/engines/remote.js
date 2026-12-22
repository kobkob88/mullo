import {
  OPENAI_MAX_MS, OPENAI_TOO_LONG, OPENAI_TOO_LONG_CODE, OPENAI_DIARIZE, ownKeyTranscribes, picksTranscribeModel, speechEngineKey,
  OWN_KEY_RETRY_CODE, OWN_JOB_LOST, OWN_SUMMARY_LOST, ELEVEN_OWN_MAX_MS, ELEVEN_OWN_TOO_LONG, ownEngineNoTranslation,
} from '../../core/own-ai.js';
import { baseCode } from '../../core/languages.js';
import { MAX_AUDIO_BYTES, MAX_JOB_AUDIO_BYTES, tooLargeError } from '../../core/transcribe-limits.js';
import { nativeUploadAvailable, startNativeUpload, waitNativeUpload, forgetNativeUpload, cancelNativeUpload, asAnswer } from '../../core/native-upload.js';

const IOS_UPLOADER = {
  start: (blob, { options, headers, handed }) => startNativeUpload(blob, { options, headers, handed }),
  wait: (id) => waitNativeUpload(id),
  forget: (id) => forgetNativeUpload(id),
  cancel: (id) => { cancelNativeUpload(id); return true; },
};

export const OFFLINE_BEFORE = 'You’re offline - nothing was sent. The recording is safe on this phone.';
export const OFFLINE_DURING = 'The connection dropped before the answer came back (weak signal?). The recording is safe on this phone.';
export const OFFLINE_WAITING = 'The connection dropped, but Mullo’s server is still writing the transcript - nothing needs sending again.';
export const OFFLINE_WAITING_SUMMARY = 'The connection dropped, but Mullo’s server is still writing the summary. It shows up here once you have signal again.';
const offline = (message) => Object.assign(new Error(message), { offline: true });
const EFFECTS_TIMEOUT_MS = 130_000;
const stoppedError = () => Object.assign(new Error('Stopped'), { stopped: true });
const failed = (body, fallback) => Object.assign(new Error(body?.error ?? fallback), body?.code ? { code: body.code } : {});
const sizeRefused = (res, body) => res.status === 413 && !body?.code && (!body?.error || /too large/i.test(body.error));

export function tokenExpiry(authorization) {
  const token = String(authorization ?? '').split(' ')[1] ?? '';
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const exp = Number(JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)))?.exp);
    return Number.isFinite(exp) && exp > 0 ? exp : null;
  } catch {
    return null;
  }
}

const FIRST_POLL_MS = 1500;
const POLL_MS = 3000;
const GIVE_UP_OFFLINE_MS = 2 * 60_000;
const GIVE_UP_MS = 20 * 60_000;
export function pollDelayMs(elapsedMs) {
  if (elapsedMs < 15_000) return POLL_MS;
  if (elapsedMs < 60_000) return 5000;
  if (elapsedMs < 5 * 60_000) return 10_000;
  return 20_000;
}
const MAX_HICCUP_DELAY_MS = 30_000;
export const GIVE_UP_DOWN_MS = 2 * 60_000;
export function hiccupDelayMs(errors, random = Math.random) {
  const base = Math.min(MAX_HICCUP_DELAY_MS, POLL_MS * 2 ** Math.max(0, errors - 1));
  return Math.round(base * (0.75 + 0.5 * random()));
}
export const SERVER_DOWN_WAITING = 'Mullo’s server isn’t answering right now. Nothing needs sending again: the note is checked again later.';
const POLL_TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 15 * 60_000;
const UPLOAD_BASE_MS = 60_000;
const UPLOAD_BYTES_PER_S = 16 * 1024;
export const uploadLimitMs = (bytes, ceiling = UPLOAD_TIMEOUT_MS) => Math.min(ceiling, UPLOAD_BASE_MS + Math.ceil((Number(bytes) || 0) / UPLOAD_BYTES_PER_S) * 1000);
const AUTH_TIMEOUT_MS = 30_000;
const SUMMARY_RETRY_MS = 3000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export const ABANDONED = 'abandoned';
const abandoned = (signal) => signal?.reason === ABANDONED;

async function send(url, init, timeoutMs = null) {
  if (init?.signal?.aborted) throw stoppedError();
  if (globalThis.navigator?.onLine === false) throw offline(OFFLINE_BEFORE);
  let timer;
  try {
    const sent = fetch(url, init);
    if (!timeoutMs) return await sent;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(offline(OFFLINE_DURING)), timeoutMs); });
    sent.catch(() => {});
    return await Promise.race([sent, late]);
  } catch (err) {
    if (init?.signal?.aborted) throw stoppedError();
    if (err instanceof TypeError) throw offline(OFFLINE_DURING);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function createRemoteEngine({ bridgeUrl, authKey = null, ownKey = null, ownProvider = null, ownTranscribe = null, ownJob = null, ownUnknown = false, sttKey = null, sttProvider = null, sttTranscribe = null, sttUnknown = false, me = () => null, wait = sleep, now = Date.now, random = Math.random, uploader = undefined, checkTimeoutMs = POLL_TIMEOUT_MS, startTimeoutMs = START_TIMEOUT_MS, uploadTimeoutMs = UPLOAD_TIMEOUT_MS, authTimeoutMs = AUTH_TIMEOUT_MS }) {
  if (typeof bridgeUrl !== 'string') return null;
  const oldKey = Boolean(ownKey) && ownJob !== 'think';
  const transcriber = sttKey ? (sttUnknown ? null : { by: 'stt', provider: sttProvider, model: sttTranscribe })
    : oldKey && !ownUnknown && ownKeyTranscribes(ownProvider) ? { by: 'key', provider: ownProvider, model: ownTranscribe } : null;
  const payer = (kind = 'transcribe', { onPlan = false } = {}) => {
    if (kind === 'chain') return 'plan';
    if (kind === 'process') return ownKey ? (ownUnknown ? null : 'key') : 'plan';
    if (onPlan) return 'plan';
    if (sttKey ? sttUnknown : Boolean(ownKey) && ownUnknown) return null;
    return transcriber ? transcriber.by : 'plan';
  };
  const ownPaid = ({ by = null, own = null } = {}) => (by === 'stt' || by === 'key' ? true : by === 'plan' ? false : own === true || Boolean(ownKey || sttKey));
  const lostOwnJob = (words, extra = {}) => Object.assign(new Error(words), { code: OWN_KEY_RETRY_CODE, ...extra });
  const collectResumed = async (id, { onPlan = false, kind = 'transcribe', signal = null, by = null, own = null } = {}) => {
    const out = await collect(id, { onPlan, kind, signal, by });
    if (out || by || typeof own === 'boolean' || onPlan || kind === 'chain' || !(ownKey || sttKey)) return { out, by: by ?? null };
    const asPlan = await collect(id, { kind, signal, by: 'plan' });
    return { out: asPlan, by: asPlan ? 'plan' : null };
  };
  const ownEngineRefusal = ({ language = null, target = null, durationMs = null } = {}) => {
    if (!transcriber || !speechEngineKey(transcriber.provider)) return null;
    if (target && baseCode(target) !== baseCode(language)) return ownEngineNoTranslation(transcriber.provider);
    if (transcriber.provider === 'elevenlabs' && Number(durationMs) > ELEVEN_OWN_MAX_MS) return ELEVEN_OWN_TOO_LONG;
    return null;
  };
  const asked = typeof authKey === 'function' ? authKey : async () => authKey;
  const current = async () => {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(offline(OFFLINE_DURING)), authTimeoutMs); });
    try { return await Promise.race([asked(), late]); } finally { clearTimeout(timer); }
  };
  const myName = () => { try { return me() || null; } catch { return null; } };
  const withMyName = (list) => {
    const first = String(myName() ?? '').trim().split(/\s+/)[0];
    const has = list.some((v) => String(v).toLocaleLowerCase().includes(first.toLocaleLowerCase()));
    return first.length >= 2 && !has ? [first, ...list] : list;
  };
  const ownHeaders = ({ onPlan = false, by = null } = {}) => {
    if (by === 'plan') return {};
    if (by === 'stt') return sttKey ? { 'X-Mullo-Own-Stt-Key': sttKey } : {};
    if (by === 'key') return ownKey ? { 'X-Mullo-Own-Key': ownKey } : {};
    return { ...(ownKey && !(onPlan && oldKey) ? { 'X-Mullo-Own-Key': ownKey } : {}), ...(sttKey && !onPlan ? { 'X-Mullo-Own-Stt-Key': sttKey } : {}) };
  };
  const authHeader = async (which = {}) => {
    const key = await current();
    return { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...ownHeaders(which) };
  };

  const KINDS = {
    transcribe: {
      path: 'transcribe', done: (r) => Array.isArray(r?.segments), unavailable: 'Transcription unavailable', failed: 'The transcription failed',
      waiting: OFFLINE_WAITING, long: 'The transcription is taking unusually long - tap Re-transcribe to check on it',
    },
    process: {
      path: 'process', done: (r) => Boolean(r) && typeof r === 'object', unavailable: 'AI engine unavailable', failed: 'The summary failed',
      waiting: OFFLINE_WAITING_SUMMARY, long: 'The summary is taking unusually long - it will be picked up when Mullo opens again',
    },
    chain: {
      path: 'transcribe', unavailable: 'AI engine unavailable', failed: 'The summary failed',
      waiting: OFFLINE_WAITING_SUMMARY, long: 'The summary is taking unusually long - it will be picked up when Mullo opens again',
    },
  };

  async function collect(id, opts = {}) {
    try {
      return await collectOnce(id, opts);
    } catch (err) {
      if ((err?.stopped || opts.signal?.aborted) && !abandoned(opts.signal)) cancelQuietly(id, opts);
      throw err;
    }
  }
  const paidBy = (kind, by) => by ?? (kind === 'chain' ? 'plan' : null);
  async function collectOnce(id, { onPlan = false, kind = 'transcribe', signal = null, by = null } = {}) {
    const k = KINDS[kind];
    by = paidBy(kind, by);
    const begun = now();
    let lostSince = null;
    let hiccups = 0;
    const nextDelay = () => Math.max(pollDelayMs(now() - begun), hiccups ? hiccupDelayMs(hiccups, random) : 0);
    for (let delay = FIRST_POLL_MS; ; delay = nextDelay()) {
      await pause(delay, kind, k.path, id);
      if (signal?.aborted) throw stoppedError();
      let body = settledAnswer(kind, seenAnswer(k.path, id));
      if (!body) {
        let res;
        try {
          res = await check(`${bridgeUrl}/api/${k.path}/jobs/${id}`, { headers: await authHeader({ onPlan, by }) }, signal);
        } catch (err) {
          if (!err.offline) throw err;
          lostSince ??= now();
          if (now() - lostSince > GIVE_UP_OFFLINE_MS) throw Object.assign(offline(k.waiting), { pending: true });
          continue;
        }
        if (res.status === 404) return null;
        body = await res.json().catch(() => null);
        if (res.status >= 500 || !body) {
          lostSince ??= now();
          hiccups += 1;
          if (now() - lostSince > GIVE_UP_DOWN_MS) throw Object.assign(new Error(SERVER_DOWN_WAITING), { pending: true });
          continue;
        }
        if (!res.ok) { lostSince = null; throw failed(body, `${k.unavailable} (${res.status})`); }
      }
      lostSince = null;
      hiccups = 0;
      if (body.state === 'cancelled') throw stoppedError();
      if (kind === 'chain') {
        const c = body.chain;
        if (body.state !== 'done' || !c || c.state === 'failed' || c.state === 'skipped' || c.state === 'cancelled') return null;
        if (c.state === 'done') return c.result && typeof c.result === 'object' ? c.result : null;
        if (now() - begun > GIVE_UP_MS) throw Object.assign(new Error(k.long), { pending: true });
        continue;
      }
      if (body.state === 'done' && k.done(body.result)) return kind === 'transcribe' && body.chain ? { ...body.result, chain: body.chain } : body.result;
      if (body.state === 'failed') throw failed(body, k.failed);
      if (now() - begun > GIVE_UP_MS) throw Object.assign(new Error(k.long), { pending: true });
    }
  }

  const SEEN_KEEP_MS = 2 * 60_000;
  const seenDone = new Map();
  const wakers = new Map();
  const seenKey = (path, id) => `${path}:${id}`;
  function rememberDone(path, id, body) {
    const key = seenKey(path, id);
    seenDone.set(key, { body, at: now() });
    for (const wake of wakers.get(key) ?? []) wake();
  }
  function seenAnswer(path, id) {
    const key = seenKey(path, id);
    const hit = seenDone.get(key);
    if (!hit) return null;
    if (now() - hit.at > SEEN_KEEP_MS) { seenDone.delete(key); return null; }
    return hit.body;
  }
  const forgetSeen = (path, id) => { seenDone.delete(seenKey(path, id)); };
  const CHAIN_OVER = new Set(['done', 'failed', 'skipped', 'cancelled']);
  function settledAnswer(kind, body) {
    if (body?.state !== 'done') return null;
    if (kind === 'chain' && body.chain && !CHAIN_OVER.has(body.chain.state)) return null;
    return body;
  }
  async function pause(ms, kind, path, id) {
    if (settledAnswer(kind, seenAnswer(path, id))) return;
    const key = seenKey(path, id);
    let wake;
    const woke = new Promise((resolve) => { wake = resolve; });
    if (!wakers.has(key)) wakers.set(key, new Set());
    wakers.get(key).add(wake);
    try {
      await Promise.race([wait(ms), woke]);
    } finally {
      const set = wakers.get(key);
      set?.delete(wake);
      if (set && !set.size) wakers.delete(key);
    }
  }

  async function check(url, init, signal) {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(offline(OFFLINE_DURING)), checkTimeoutMs); });
    try {
      return await Promise.race([send(url, { ...init, ...(signal ? { signal } : {}) }), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  function transcribeOptions({ language, target, vocabulary = [], durationMs = null, mime, speech = null, keep = null, strict = false, talk = false, onPlan = false, model = null, then = null, note = null }) {
    return {
      lang: language || null,
      out: target || null,
      vocabulary: withMyName(vocabulary).slice(0, 60),
      duration_ms: durationMs ? Math.round(durationMs) : null,
      mime,
      speech,
      ...(keep ? { keep } : {}),
      ...(strict ? { strict: true } : {}),
      ...(talk ? { talk: true } : {}),
      ...(model && transcriber && !onPlan && picksTranscribeModel(transcriber.provider) ? { model } : {}),
      ...(then && !ownKey ? { then: { ...then, ...(myName() ? { me: myName() } : {}) } }
        : ownKey && typeof note === 'string' && note ? { then: { note } } : {}),
    };
  }

  const nativeUploader = () => {
    if (uploader !== undefined) return uploader;
    return bridgeUrl === '' && nativeUploadAvailable() ? IOS_UPLOADER : null;
  };

  async function fromIos(ios, blob, { options, onPlan, job, resumeUpload, by = null }) {
    const signal = job?.signal ?? null;
    let id = resumeUpload;
    let st = id ? await ios.wait(id) : { state: 'unknown' };
    if (signal?.aborted) throw stoppedError();
    if (st.state === 'unknown' || st.state === 'failed') {
      if (id) ios.forget(id);
      if (id && st.state === 'failed') await job?.uploadGone?.();
      if (globalThis.navigator?.onLine === false) throw offline(OFFLINE_BEFORE);
      id = await ios.start(blob, { options, headers: await authHeader({ onPlan }), handed: async (got) => { await job?.handed?.(got, { by }); } });
      if (!id) { await job?.uploadGone?.(); return null; }
      if (signal?.aborted) { ios.cancel?.(id) ?? ios.forget(id); throw stoppedError(); }
      st = await ios.wait(id);
      if (signal?.aborted) throw stoppedError();
    }
    if (st.state === 'sending') throw Object.assign(new Error('The recording is still going up to Mullo\'s server - it will be picked up when Mullo opens again'), { pending: true });
    if (st.state === 'failed') {
      ios.forget(id);
      await job?.uploadGone?.();
      throw offline(OFFLINE_DURING);
    }
    if (st.state !== 'done' || Number(st.status) === 401) {
      ios.forget(id);
      await job?.uploadGone?.();
      return null;
    }
    return Object.assign(asAnswer(st), { upload: id });
  }

  async function cancel(id, { onPlan = false, kind = 'transcribe', by = null } = {}) {
    if (!id) return null;
    try {
      const path = KINDS[kind]?.path ?? 'transcribe';
      forgetSeen(path, id);
      const res = await send(`${bridgeUrl}/api/${path}/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: await authHeader({ onPlan, by: paidBy(kind, by) }) }, startTimeoutMs);
      if (res.status === 204) return { state: 'cancelled' };
      if (res.status === 404) return { state: 'gone' };
      if (res.status === 200) {
        const body = await res.json().catch(() => null);
        return body && typeof body.state === 'string' ? body : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  async function peek(id, { onPlan = false, kind = 'transcribe', by = null } = {}) {
    if (!id) return null;
    try {
      const res = await check(`${bridgeUrl}/api/${KINDS[kind]?.path ?? 'transcribe'}/jobs/${encodeURIComponent(id)}`, { headers: await authHeader({ onPlan, by: paidBy(kind, by) }) }, null);
      if (res.status === 404) return { state: 'gone' };
      if (!res.ok) return null;
      const body = await res.json().catch(() => null);
      if (body?.state === 'done') rememberDone(KINDS[kind]?.path ?? 'transcribe', id, body);
      return body && typeof body.state === 'string' ? { state: body.state, ...(body.chain ? { chain: { state: body.chain.state } } : {}) } : null;
    } catch {
      return null;
    }
  }
  const cancelQuietly = (id, { onPlan = false, kind = 'transcribe', by = null } = {}) => { cancel(id, { onPlan, kind, by }).catch(() => {}); };

  async function transcribeNow(form, { onPlan = false, size = 0 } = {}) {
    if (size > MAX_AUDIO_BYTES) throw tooLargeError(MAX_AUDIO_BYTES);
    const res = await send(`${bridgeUrl}/api/transcribe`, { method: 'POST', headers: await authHeader({ onPlan }), body: form });
    const body = await res.json().catch(() => null);
    if (sizeRefused(res, body)) throw tooLargeError(MAX_AUDIO_BYTES);
    if (!res.ok) throw failed(body, `Transcription unavailable (${res.status})`);
    if (!Array.isArray(body?.segments)) throw offline(OFFLINE_DURING);
    return body;
  }

  return {
    id: 'remote',
    paysOwn: Boolean(transcriber),
    transcribeProvider: transcriber?.provider ?? null,
    thinksOwn: Boolean(ownKey) && !ownUnknown,
    payer,
    async me() {
      const auth = await authHeader();
      if (!auth.Authorization) return null;
      const res = await send(`${bridgeUrl}/api/me`, { headers: auth });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Mullo Pro unavailable (${res.status})`);
      return body;
    },
    async process({ segments, template, language, today, vocabulary = [], memory = [], corrections = null, model = null, write = null, job = null, keep = null, pauses = null, tags = [], ownWords = false }) {
      const signal = job?.signal ?? null;
      if (job?.chained) {
        const server = await collect(job.chained, { kind: 'chain', signal });
        if (server) return { ...server, job: job.chained, chained: true, by: 'plan' };
      }
      if (job?.resume) {
        const { out: earlier, by: readAs } = await collectResumed(job.resume, { kind: 'process', signal, by: job.by ?? null, own: job.own ?? null });
        if (earlier) return { ...earlier, job: job.resume, by: readAs };
        if (ownPaid(job)) throw lostOwnJob(OWN_SUMMARY_LOST, { gone: true });
      }
      if (job?.collectOnly) throw Object.assign(new Error('The summary didn\u2019t finish'), { gone: true });
      const fields = { segments, template, language, today, vocabulary, ...(memory?.length ? { memory } : {}), ...(corrections?.length ? { corrections } : {}), ...(tags?.length ? { tags } : {}), ...(myName() ? { me: myName() } : {}), ...(model ? { model } : {}), ...(model?.startsWith('gpt-') ? { agreeOpenAI: true } : {}), ...(write ? { write } : {}), ...(pauses?.length ? { pauses } : {}), ...(ownWords ? { ownWords: true } : {}) };
      const post = async (path, body) => send(`${bridgeUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
        body,
        ...(signal ? { signal } : {}),
      }, path === '/api/process/jobs' ? startTimeoutMs : null);
      const once = async (path, body) => {
        try {
          return await post(path, body);
        } catch (err) {
          if (err.message !== OFFLINE_DURING) throw err;
          await wait(SUMMARY_RETRY_MS);
          return post(path, body);
        }
      };
      let res = await once('/api/process/jobs', JSON.stringify({ ...fields, ...(keep ? { keep } : {}) }));
      if (res.status === 404) res = await once('/api/process', JSON.stringify(fields));
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw failed(body, `AI engine unavailable (${res.status})`);
      if (res.status !== 202) return body;
      if (!body?.job) throw offline(OFFLINE_DURING);
      const by = payer('process');
      if (signal?.aborted) { if (!abandoned(signal)) cancelQuietly(body.job, { kind: 'process', by }); throw stoppedError(); }
      await job?.started?.(body.job, { by });
      const out = await collect(body.job, { kind: 'process', signal, by });
      if (!out) throw new Error('The server lost this summary - try again');
      return { ...out, job: body.job, by };
    },
    async portal() {
      const res = await send(`${bridgeUrl}/api/billing/portal`, { method: 'POST', headers: await authHeader() });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Payments unavailable (${res.status})`);
      return body;
    },
    async chat(payload, { timeoutMs = null } = {}) {
      let res;
      try {
        res = await send(`${bridgeUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
          body: JSON.stringify(payload),
        }, timeoutMs);
      } catch (err) {
        if (err?.message === OFFLINE_BEFORE) err.notSent = true;
        throw err;
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(failed(body, `Ask unavailable (${res.status})`), { status: res.status });
      return body;
    },
    async teach(payload) {
      const res = await send(`${bridgeUrl}/api/teach`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw failed(body, `Teach Mullo unavailable (${res.status})`);
      return body;
    },
    async visual(payload) {
      const res = await send(`${bridgeUrl}/api/visual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
        body: JSON.stringify({ ...payload, ...(myName() ? { me: myName() } : {}) }),
      }, EFFECTS_TIMEOUT_MS);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(failed(body, `Visual summary unavailable (${res.status})`), { status: res.status });
      return body;
    },
    async effects(payload) {
      let res;
      try {
        res = await send(`${bridgeUrl}/api/effects`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
          body: JSON.stringify(payload),
        }, EFFECTS_TIMEOUT_MS);
      } catch (err) {
        if (err?.message === OFFLINE_BEFORE) err.notSent = true;
        throw err;
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(failed(body, `Mullo AI unavailable (${res.status})`), { status: res.status });
      return body;
    },
    async effectsReady(watchId, { peek = false } = {}) {
      const res = await send(`${bridgeUrl}/api/effects/ready?id=${encodeURIComponent(watchId)}${peek ? '&peek=1' : ''}`, {
        headers: { ...(await authHeader()) },
      }, POLL_TIMEOUT_MS);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(failed(body, `Mullo AI unavailable (${res.status})`), { status: res.status });
      return body;
    },
    async inboxDelete(watchId) {
      const res = await send(`${bridgeUrl}/api/inbox/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
        body: JSON.stringify({ id: watchId }),
      }, POLL_TIMEOUT_MS);
      if (!res.ok) return null;
      return (await res.json().catch(() => ({})))?.state ?? null;
    },
    async watchForget(watchId) {
      const res = await send(`${bridgeUrl}/api/watch/forget`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
        body: JSON.stringify({ id: watchId }),
      }, POLL_TIMEOUT_MS);
      return res.ok;
    },
    async accountChanged({ tasks = [], notes = [], from = null } = {}) {
      const res = await send(`${bridgeUrl}/api/account/changed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
        body: JSON.stringify({ tasks, notes, ...(from ? { from } : {}) }),
      }, POLL_TIMEOUT_MS);
      if (!res.ok) return null;
      return res.json().catch(() => null);
    },
    async setBackground(want) {
      const res = await send(`${bridgeUrl}/api/effects/background`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
        body: JSON.stringify({ on: want?.on === true, learn: want?.learn === true, answers: want?.answers === true }),
      }, POLL_TIMEOUT_MS);
      if (!res.ok) throw Object.assign(failed(await res.json().catch(() => ({})), `Mullo AI unavailable (${res.status})`), { status: res.status });
      return true;
    },
    hasOwnKey: Boolean(ownKey || sttKey),
    summaryIsTheirs: Boolean(ownKey),
    async transcribe(blob, { language, target, vocabulary = [], durationMs, speech = null, job = null, keep = null, strict = false, talk = false, onPlan = false, model = null, then = null, note = null }) {
      const signal = job?.signal ?? null;
      if (job?.resume) {
        const { out: earlier, by: readAs } = await collectResumed(job.resume, { onPlan, signal, by: job.by ?? null, own: job.own ?? null });
        if (earlier) return { ...earlier, job: job.resume, by: readAs };
        if (!onPlan && ownPaid(job)) throw lostOwnJob(OWN_JOB_LOST);
      }
      const diarize = (model ?? transcriber?.model ?? OPENAI_DIARIZE) === OPENAI_DIARIZE;
      if (transcriber?.provider === 'openai' && !onPlan && diarize && durationMs > OPENAI_MAX_MS) {
        throw Object.assign(new Error(OPENAI_TOO_LONG), { code: OPENAI_TOO_LONG_CODE });
      }
      const refused = onPlan ? null : ownEngineRefusal({ language, target, durationMs });
      if (refused) throw Object.assign(new Error(refused), { code: OWN_KEY_RETRY_CODE, notSent: true });
      const by = payer('transcribe', { onPlan });
      if (blob.size > MAX_JOB_AUDIO_BYTES) {
        if (job?.upload) nativeUploader()?.forget(job.upload);
        throw tooLargeError(MAX_JOB_AUDIO_BYTES);
      }
      const options = transcribeOptions({ language, target, vocabulary, durationMs, mime: blob.type || 'audio/webm', speech, keep, strict, talk, onPlan, model, then, note });
      const form = new FormData();
      form.append('options', JSON.stringify(options));
      form.append('audio', blob, 'audio');
      const ios = nativeUploader();
      let upload = null;
      let res = null;
      job?.sending?.(true);
      try {
        res = ios ? await fromIos(ios, blob, { options, onPlan, job, resumeUpload: job?.upload ?? null, by }) : null;
        upload = res?.upload ?? null;
        res ??= await send(`${bridgeUrl}/api/transcribe/jobs`, { method: 'POST', headers: await authHeader({ onPlan }), body: form, ...(signal ? { signal } : {}) }, uploadLimitMs(blob.size, uploadTimeoutMs));
      } finally {
        job?.sending?.(false);
      }
      if (res.status === 404) { if (upload) ios.forget(upload); return transcribeNow(form, { onPlan, size: blob.size }); }
      const body = await res.json().catch(() => null);
      if (upload && (!res.ok || !body?.job)) ios.forget(upload);
      if (sizeRefused(res, body)) throw tooLargeError(MAX_JOB_AUDIO_BYTES);
      if (!res.ok) throw failed(body, `Transcription unavailable (${res.status})`);
      if (!body?.job) throw offline(OFFLINE_DURING);
      const paid = upload && upload === (job?.upload ?? null) ? job.by ?? null : by;
      if (signal?.aborted) { if (upload) ios.forget(upload); if (!abandoned(signal)) cancelQuietly(body.job, { onPlan, by: paid }); throw stoppedError(); }
      await job?.started?.(body.job, { by: paid });
      if (upload) ios.forget(upload);
      const out = await collect(body.job, { onPlan, signal, by: paid });
      if (!out) throw new Error('The server lost this transcription - try again');
      return { ...out, job: body.job, by: paid };
    },
    async stopUploadChoices({ language = null, target = null, vocabulary = [], keep = null, talk = false, then = null, note = null } = {}) {
      if (!nativeUploader()) return null;
      if (ownEngineRefusal({ language, target })) return null;
      const headers = await authHeader();
      const expiresAt = tokenExpiry(headers.Authorization);
      if (!expiresAt) return null;
      const diarize = (transcriber?.model ?? OPENAI_DIARIZE) === OPENAI_DIARIZE;
      const by = payer('transcribe');
      return {
        options: transcribeOptions({ language, target, vocabulary, mime: 'audio/mp4', keep, talk, then, note }),
        headers,
        expires_at: expiresAt,
        max_ms: transcriber?.provider === 'openai' && diarize ? OPENAI_MAX_MS : transcriber?.provider === 'elevenlabs' ? ELEVEN_OWN_MAX_MS : null,
        ...(by ? { by } : {}),
      };
    },
    async ownModels(job, pick) {
      const res = await send(`${bridgeUrl}/api/own-key/${job === 'summary' ? 'summary' : 'transcribe'}-models`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authHeader()) },
        body: JSON.stringify(pick === undefined ? {} : { pick }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw failed(body, `Mullo's server answered ${res.status}`);
      return body;
    },
    cancel,
    peek,
    async collectJob(id, { onPlan = false, kind = 'transcribe', signal = null, by = null, own = null } = {}) {
      const { out, by: readAs } = await collectResumed(id, { onPlan, kind, signal, by, own });
      return out ? { ...out, job: id, ...(readAs ? { by: readAs } : {}) } : null;
    },
    ownRefusal: (note) => ownEngineRefusal(note),
    async release(id, { onPlan = false, kind = 'transcribe', by = null } = {}) {
      forgetSeen(KINDS[kind].path, id);
      try {
        const res = await send(`${bridgeUrl}/api/${KINDS[kind].path}/jobs/${id}`, { method: 'DELETE', headers: await authHeader({ onPlan, by }) });
        return res.status === 204 || res.status === 404;
      } catch {
        return false;
      }
    },
  };
}
