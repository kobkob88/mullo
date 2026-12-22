import { disk } from './disk.js';
import { inAndroidApp } from './native.js';

const KEY = 'echo:own-ai';
const STT_KEY = 'echo:own-stt';
const NOTE = 'echo:own-key-note';
const native = () => globalThis.MulloNative ?? null;
const SEALED = /^mk1\.[\w-]+\.[\w-]+$/;
const UNEXPECTED = 'Mullo\'s server sent back something unexpected.';
const named = (m) => ({ id: String(m.id), label: String(m.label ?? m.id) });

const lost = (saved) => inAndroidApp() && !saved;

export function ownAi(config) {
  const saved = disk.get(KEY, null);
  const sealed = inAndroidApp() ? (config?.aiOwnKey ?? null) : (saved?.sealed ?? null);
  if (!sealed) return null;
  if (lost(saved)) return { sealed, provider: null, hint: '', job: null, transcribe: null, summary: null, unknown: true };
  return {
    sealed, provider: saved?.provider ?? 'gemini', hint: saved?.hint ?? '', job: saved?.job === 'think' ? 'think' : null,
    transcribe: saved?.transcribe ?? null, summary: saved?.summary ?? null,
  };
}

export function ownStt(config) {
  const saved = disk.get(STT_KEY, null);
  const sealed = inAndroidApp() ? (config?.aiOwnSttKey ?? null) : (saved?.sealed ?? null);
  if (!sealed) return null;
  if (lost(saved)) return { sealed, provider: null, hint: '', job: 'transcribe', transcribe: null, unknown: true };
  return { sealed, provider: saved?.provider ?? null, hint: saved?.hint ?? '', job: 'transcribe', transcribe: saved?.transcribe ?? null };
}

export const ownKeys = (config) => ({ think: ownAi(config), stt: ownStt(config) });

export function transcriptKey({ think = null, stt = null } = {}) {
  if (stt) return stt.unknown ? null : stt;
  return think && !think.unknown && !think.job && ownKeyTranscribes(think.provider) ? think : null;
}
export const textKey = ({ think = null } = {}) => (think && !think.unknown ? think : null);

export function keepOwnAi({ sealed, provider = 'gemini', hint = '', job = null, transcribe = null, summary = null }) {
  if (!SEALED.test(sealed ?? '') || job === 'transcribe') return UNEXPECTED;
  const record = {
    provider, hint, ...(job === 'think' ? { job } : {}),
    ...(transcribe?.id && job !== 'think' ? { transcribe: named(transcribe) } : {}), ...(summary?.id ? { summary: named(summary) } : {}),
  };
  if (inAndroidApp()) {
    if (typeof native()?.setOwnKey !== 'function') return 'Update the Mullo app to use your own key.';
    const result = native().setOwnKey(sealed);
    if (result !== 'ok') return result;
    disk.set(KEY, record);
  } else {
    disk.set(KEY, { ...record, sealed });
  }
  return null;
}

export const STT_NEEDS_UPDATE = 'Update the Mullo app to add a transcription key.';
export function keepOwnStt({ sealed, provider = null, hint = '', job = null, transcribe = null }) {
  if (!SEALED.test(sealed ?? '') || job !== 'transcribe') return UNEXPECTED;
  const record = { provider, hint, job, ...(transcribe?.id ? { transcribe: named(transcribe) } : {}) };
  if (inAndroidApp()) {
    if (typeof native()?.setOwnSttKey !== 'function') return STT_NEEDS_UPDATE;
    const result = native().setOwnSttKey(sealed);
    if (result !== 'ok') return result;
    disk.set(STT_KEY, record);
  } else {
    disk.set(STT_KEY, { ...record, sealed });
  }
  return null;
}
export const canKeepStt = () => !inAndroidApp() || typeof native()?.setOwnSttKey === 'function';

export function dropOwnAi() {
  if (typeof native()?.clearOwnKey === 'function') native().clearOwnKey();
  disk.remove(KEY);
}
export function dropOwnStt() {
  if (typeof native()?.clearOwnSttKey === 'function') native().clearOwnSttKey();
  disk.remove(STT_KEY);
  disk.remove(NOTE);
}

export async function addOwnKey({ key, job, alsoTranscribe = false, seal }) {
  const plain = String(key ?? '').trim();
  if (!plain) throw new Error('Paste your key first');
  if (job === 'transcribe') {
    if (!canKeepStt()) throw new Error(STT_NEEDS_UPDATE);
    const body = await seal({ key: plain, job: 'transcribe' });
    const problem = keepOwnStt(body ?? {});
    if (problem) throw new Error(problem);
    disk.remove(NOTE);
    return { job, provider: body.provider ?? null, hint: body.hint ?? '', transcribe: null };
  }
  const body = await seal({ key: plain, job: 'think' });
  const problem = keepOwnAi(body ?? {});
  if (problem) throw new Error(problem);
  const out = { job: 'think', provider: body.provider ?? null, hint: body.hint ?? '', transcribe: null };
  if (!alsoTranscribe || !ownKeyTranscribes(body.provider)) return out;
  try {
    if (!canKeepStt()) throw new Error(STT_NEEDS_UPDATE);
    const second = await seal({ key: plain, job: 'transcribe' });
    const why = keepOwnStt(second ?? {});
    if (why) throw new Error(why);
    disk.remove(NOTE);
    return { ...out, transcribe: { added: true } };
  } catch (err) {
    const why = String(err?.message ?? 'Mullo\'s server didn\'t answer.');
    disk.set(NOTE, `Your thinking key is in use, but it was not added as your transcription key: ${why}`);
    return { ...out, transcribe: { added: false, why } };
  }
}

export const keyNote = () => disk.get(NOTE, null);
export const clearKeyNote = () => disk.remove(NOTE);

export function transcribeModelView(answer) {
  const models = Array.isArray(answer?.models) ? answer.models : [];
  const fixed = !models.length && answer?.fixed?.label
    ? { label: String(answer.fixed.label), line: answer.fixed.line ? String(answer.fixed.line) : null } : null;
  return { fixed, models };
}

export const PROVIDER_LABEL = { gemini: 'Gemini', openai: 'OpenAI', anthropic: 'Claude', soniox: 'Soniox', elevenlabs: 'ElevenLabs' };
export const PROVIDER_BILLER = { gemini: 'Google', openai: 'OpenAI', anthropic: 'Anthropic', soniox: 'Soniox', elevenlabs: 'ElevenLabs' };
export const transcribesWith = (provider) => provider !== 'anthropic';
export const OPENAI_MAX_MS = 1_400_000;
export const OPENAI_TOO_LONG = 'OpenAI takes recordings up to 23 minutes. Use Gemini or Mullo\'s plan for this one.';
export const OPENAI_TOO_LONG_CODE = 'openai_too_long';
export const OPENAI_DIARIZE = 'gpt-4o-transcribe-diarize';
export const OWN_KEY_RETRY_CODE = 'own_key_retry';
export const ownEngineNoTranslation = (provider) => {
  const name = PROVIDER_LABEL[provider] ?? 'Your transcription key';
  return `${name} can't write the transcript in another language. Nothing was sent to ${name}. Set the transcript language to the spoken one, or use Mullo's plan for this one`;
};
export const ELEVEN_OWN_MAX_MS = 8_000_000;
export const ELEVEN_OWN_TOO_LONG = `This recording is too long for ElevenLabs to finish in the time Mullo's server has (about ${Math.floor(ELEVEN_OWN_MAX_MS / 60_000)} minutes of audio). Nothing was sent to ElevenLabs. Use Mullo's plan for this one`;
export const OWN_JOB_LOST = 'Mullo\'s server no longer has that transcription. Your key\'s company may already have billed you for it';
export const OWN_SUMMARY_LOST = 'Mullo\'s server no longer has that summary. Your key\'s company may already have billed you for it';
export const OWN_STT_KEY_GONE_CODE = 'own_stt_key_gone';
export const OWN_STT_KEY_ELSEWHERE_CODE = 'own_stt_key_elsewhere';
export const OWN_KEY_WRONG_HEADER_CODE = 'own_key_wrong_header';
export const KEY_PROBLEM_CODES = [OWN_STT_KEY_GONE_CODE, OWN_STT_KEY_ELSEWHERE_CODE, OWN_KEY_WRONG_HEADER_CODE];
export const picksTranscribeModel = (provider) => provider === 'gemini' || provider === 'openai';
export const speechEngineKey = (provider) => provider === 'soniox' || provider === 'elevenlabs';
export const ownKeyTranscribes = (provider) => provider === 'gemini' || provider === 'openai';
export const picksSummaryModel = (provider) => provider === 'openai' || provider === 'anthropic';
export const SUMMARY_DEFAULT_LABEL = { openai: 'GPT-6 Luna', anthropic: 'Claude Opus 5.5' };

export function keyWaitsForSignIn(config, signedInToMullo) {
  const mullo = config?.aiPlan === 'pro' || config?.aiPlan === 'account';
  return Boolean(mullo && !signedInToMullo && (config.aiPlan === 'pro' || ownAi(config) || ownStt(config)));
}

export const mulloSignInHref = (config) => (config?.ownServer ? '#/settings/mullo-account' : '#/settings/account');
