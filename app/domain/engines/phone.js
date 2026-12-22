const onPhone = () => globalThis.MulloOnPhone ?? null;
export const onPhoneAvailable = () => typeof onPhone()?.status === 'function';
const ask = async (op, ...args) => {
  try { return JSON.parse(await onPhone()[op](...args)); } catch { return null; }
};

let switchOn = false;
const noteSwitch = (st) => { if (st && typeof st.on === 'boolean') switchOn = st.on; return st; };
export const onPhoneSwitchOn = () => onPhoneAvailable() && switchOn;
export const onPhoneStatus = (language = null) => (onPhoneAvailable() ? ask('status', language ?? '').then(noteSwitch) : Promise.resolve(null));
export const setOnPhone = (on, language = null) => (onPhoneAvailable() ? ask('set', Boolean(on), language ?? '').then(noteSwitch) : Promise.resolve(null));

export const removeOnPhone = () => (typeof onPhone()?.remove === 'function' ? ask('remove') : Promise.resolve(null));

const WAIT = { battery: 'battery', hot: 'hot', 'not downloaded yet': 'download' };
const NO = { language: 'language', translation: 'translation' };

export async function onPhoneRoute(language, target = null) {
  if (!onPhoneAvailable()) return null;
  const a = await ask('can', language ?? '', target ?? '');
  if (!a) return null;
  switchOn = a.ok === true || Boolean(WAIT[a.why] || NO[a.why]);
  if (a.ok === true) return { ok: true };
  if (WAIT[a.why]) return { wait: WAIT[a.why] };
  if (NO[a.why]) return { no: NO[a.why] };
  return null;
}

export async function onPhoneCan(language, target = null) {
  return (await onPhoneRoute(language, target))?.ok === true;
}

const PIECE = 384 * 1024;
function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

let jobs = 0;
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const NO_ANSWER = { state: 'failed', error: 'no answer' };

export async function transcribeOnPhone(blob, { language, id: earlier = null, collectOnly = null, onStarted = async () => {}, onProgress = () => {}, pollMs = 1000 } = {}) {
  if (!onPhoneAvailable()) throw new Error('Not in the phone app.');
  let id = earlier;
  let state = earlier ? await ask('result', earlier) : null;
  if (!state || !['working', 'waiting', 'done', 'failed'].includes(state.state)) {
    if (collectOnly) throw Object.assign(new Error(`Waiting on this phone (${collectOnly}).`), { wait: collectOnly, id: null });
    jobs += 1;
    id = `n${Date.now().toString(36)}${jobs}`;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    for (let at = 0; at < bytes.length; at += PIECE) {
      if (!(await onPhone().put(id, base64(bytes.subarray(at, at + PIECE)), at === 0))) throw new Error('The phone couldn\'t take the audio.');
    }
    await onStarted(id);
    state = (await ask('start', id, language ?? '')) ?? NO_ANSWER;
  }
  while (state.state === 'working') {
    onProgress(Number(state.progress) || 0);
    await wait(pollMs);
    state = (await ask('result', id)) ?? NO_ANSWER;
  }
  if (state.state === 'waiting') throw Object.assign(new Error(`Waiting on this phone (${state.why ?? 'busy'}).`), { wait: WAIT[state.why] ?? state.why ?? 'battery', id });
  if (state.state !== 'done') throw new Error(`On-phone transcription didn't finish (${state.error ?? state.state}).`);
  return { segments: Array.isArray(state.segments) ? state.segments : [], engine: 'phone' };
}
