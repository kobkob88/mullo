const native = () => globalThis.MulloNative ?? null;

export const inAndroidApp = () => typeof native()?.setProKey === 'function';
export const inPhoneApp = () => typeof native()?.recordingStarted === 'function';

export function saveProKey(key) {
  if (!inAndroidApp()) return 'Mullo Pro is set in the Android app.';
  const result = native().setProKey(String(key ?? '').trim());
  return result === 'ok' ? null : result;
}

export function removeProKey() {
  if (inAndroidApp()) native().clearProKey();
}

export const appBuild = () => {
  try { return typeof native()?.appBuild === 'function' ? String(native().appBuild() || '').replace(/[^0-9A-Za-z.]/g, '') : ''; } catch { return ''; }
};

export const proKeyHint = () => (inAndroidApp() ? native().proKeyHint() : '');

const google = () => globalThis.MulloGoogle ?? null;
let googleWaiting = null;

export const googleSignInAvailable = () => typeof google()?.signIn === 'function' && google().available() === true;

export function googleIdToken(nonceHash) {
  return new Promise((resolve, reject) => {
    googleWaiting?.reject(Object.assign(new Error('Cancelled'), { cancelled: true }));
    googleWaiting = { resolve, reject };
    google().signIn(nonceHash);
  });
}

export function googleAnswer(detail) {
  const waiting = googleWaiting;
  googleWaiting = null;
  if (!waiting) return;
  let answer;
  try { answer = JSON.parse(detail); } catch { answer = { error: 'Google sign-in didn\'t work.' }; }
  if (answer.idToken) waiting.resolve(answer.idToken);
  else waiting.reject(Object.assign(new Error(answer.error ?? 'Google sign-in didn\'t work.'), { cancelled: Boolean(answer.cancelled) }));
}

const apple = () => globalThis.MulloApple ?? null;

export const appleSignInAvailable = () => typeof apple()?.signIn === 'function';
export const appleCodeAvailable = () => typeof apple()?.code === 'function';

export async function appleIdToken(nonceHash) {
  let answer;
  try { answer = JSON.parse(await apple().signIn(nonceHash)); } catch { answer = { error: 'Apple sign-in didn\'t work.' }; }
  if (answer?.idToken) return answer.idToken;
  throw Object.assign(new Error(answer?.error ?? 'Apple sign-in didn\'t work.'), { cancelled: Boolean(answer?.cancelled) });
}

export async function appleAuthCode() {
  let answer;
  try { answer = JSON.parse(await apple().code()); } catch { answer = { error: 'Apple didn\'t answer.' }; }
  if (answer?.code) return answer.code;
  throw Object.assign(new Error(answer?.error ?? 'Apple didn\'t answer.'), { cancelled: Boolean(answer?.cancelled) });
}

const appStore = () => globalThis.MulloStore ?? null;
const play = () => globalThis.MulloPlay ?? null;
export const storeKind = () => (typeof appStore()?.buy === 'function' ? 'apple' : typeof play()?.ask === 'function' ? 'google' : null);
export const storeAvailable = () => storeKind() !== null;
export const storeSellsMax = () => storeKind() === 'google' || typeof appStore()?.products === 'function';
const STORE_NAME = { apple: 'The App Store', google: 'Google Play' };
const storeProblem = () => ({ error: `${STORE_NAME[storeKind()] ?? 'The store'} didn't answer. Try again.` });

const playWaiting = new Map();
let playAsks = 0;
function playAsk(op, arg = '') {
  return new Promise((resolve) => {
    playAsks += 1;
    const id = `s${playAsks}`;
    playWaiting.set(id, resolve);
    try { play().ask(id, op, String(arg)); } catch { playWaiting.delete(id); resolve(JSON.stringify(storeProblem())); }
  });
}
export function storeAnswer(detail) {
  let msg;
  try { msg = JSON.parse(detail); } catch { return null; }
  if (!msg?.id) return 'update';
  const resolve = playWaiting.get(msg.id);
  playWaiting.delete(msg.id);
  resolve?.(JSON.stringify(msg.answer ?? storeProblem()));
  return null;
}

const storeAsk = async (op, ...args) => {
  try {
    const kind = storeKind();
    const raw = kind === 'apple' ? await appStore()[op](...args) : kind === 'google' ? await playAsk(op, JSON.stringify(args)) : null;
    return JSON.parse(raw);
  } catch { return storeProblem(); }
};
export async function storeProducts() {
  if (storeKind() === 'apple' && typeof appStore().products !== 'function') {
    const pro = await storeAsk('product');
    return pro.error ? pro : { plans: { pro } };
  }
  return storeAsk('products');
}
export const storeBuy = (userId, plan = 'pro') => storeAsk('buy', String(userId), plan === 'max' ? 'max' : 'pro');
export const storeCurrent = () => storeAsk('current');
export const storeRestore = () => storeAsk('restore');
export const storeAcknowledge = (purchaseToken) => storeAsk('acknowledge', String(purchaseToken));
export const storeManage = () => { if (storeKind() === 'apple') appStore().manage(); };

export const LONG_SHARE = 4000;
const CAPTION_MAX = 1000;

export function shareCaption(caption) {
  return caption.length > CAPTION_MAX ? `${caption.slice(0, CAPTION_MAX - 30).trimEnd()}\n… (all of it is in the file)` : caption;
}

export async function shareText(title, text, { caption = null } = {}) {
  const asFile = caption != null && text.length > LONG_SHARE;
  if (asFile && typeof native()?.shareTextFile === 'function') {
    native().shareTextFile(title, shareCaption(caption), text);
    return 'shared';
  }
  if (typeof native()?.shareText === 'function') { native().shareText(title, text); return 'shared'; }
  if (asFile && navigator.canShare) {
    const file = new File([text], `${title.replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim().slice(0, 60) || 'Mullo note'}.txt`, { type: 'text/plain' });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ title, text: shareCaption(caption), files: [file] }); return 'shared'; } catch { return 'cancelled'; }
    }
  }
  if (navigator.share) {
    try { await navigator.share({ title, text }); return 'shared'; } catch { return 'cancelled'; }
  }
  return (await copyText(text)) ? 'copied' : 'failed';
}

export async function copyText(text) {
  if (typeof native()?.copyText === 'function') { native().copyText(text); return true; }
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export async function shareFile(name, blob) {
  const mime = blob.type;
  if (typeof native()?.shareFile === 'function') {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return native().shareFile(name, mime, btoa(bin)) ? 'shared' : 'unsupported';
  }
  if (inAndroidApp()) return 'unsupported';
  const ext = mime === 'application/pdf' ? 'pdf' : 'png';
  const file = new File([blob], `${name.replace(/[^\p{L}\p{N} _-]+/gu, ' ').trim().slice(0, 60) || 'Mullo note'}.${ext}`, { type: mime });
  if (navigator.canShare?.({ files: [file] }) && matchMedia?.('(pointer: coarse)')?.matches) {
    try { await navigator.share({ files: [file], title: name }); return 'shared'; } catch (err) { return err?.name === 'AbortError' ? 'cancelled' : 'unsupported'; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'saved';
}

export async function copyImage(blob) {
  try { await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]); return true; } catch { return false; }
}

export function askToUseServer(url, key) {
  if (typeof native()?.setServer !== 'function') return 'Changing the server is in the Android app for now.';
  const result = native().setServer(String(url ?? ''), String(key ?? ''));
  return result === 'asked' ? null : result;
}

export function finishServerChange(ok) {
  if (typeof native()?.finishServerChange === 'function') native().finishServerChange(Boolean(ok));
}

export function askToUseMulloServer() {
  if (typeof native()?.useMulloServer !== 'function') return 'Changing the server is in the Android app for now.';
  const result = native().useMulloServer();
  return result === 'asked' ? null : result;
}

export const watchHere = () => typeof globalThis.MulloWatch?.sendReply === 'function';
export function sendWatchReply(reply) {
  const w = globalThis.MulloWatch;
  if (typeof w?.sendReply !== 'function') return false;
  return w.sendReply(JSON.stringify(reply)) === true;
}

export function addToCalendar({ title, description = '', date, time = null, minutes = null, rrule = null }) {
  if (typeof native()?.addEvent === 'function') {
    return native().addEvent(JSON.stringify({ title: String(title ?? ''), description: String(description ?? ''), date: String(date ?? ''), time, minutes, rrule })) === true;
  }
  if (typeof native()?.addToCalendar !== 'function') return false;
  return native().addToCalendar(String(title ?? ''), String(description ?? ''), String(date ?? '')) === true;
}

export function pushAiPrefs(prefs) {
  if (typeof native()?.setAiPrefs === 'function') native().setAiPrefs(JSON.stringify(prefs));
}

export const micAllowedOnPhone = () => (typeof native()?.micAllowed === 'function' ? native().micAllowed() === true : null);
export const canOpenAppSettings = () => typeof native()?.openAppSettings === 'function';
export function openAppSettings() {
  if (!canOpenAppSettings()) return false;
  native().openAppSettings();
  return true;
}

export const pushOnPhone = () => typeof native()?.pushInfo === 'function';
const pushAnswer = async (call) => {
  try {
    const o = JSON.parse(await call());
    return o && typeof o === 'object' ? o : null;
  } catch { return null; }
};
export const pushInfo = () => (pushOnPhone() ? pushAnswer(() => native().pushInfo()) : Promise.resolve(null));

export const watchLogOnPhone = () => typeof native()?.watchInboxLog === 'function';
export async function watchInboxLog() {
  if (!watchLogOnPhone()) return [];
  try {
    const list = JSON.parse(await native().watchInboxLog());
    return Array.isArray(list) ? list.filter((x) => x && typeof x === 'object') : [];
  } catch { return []; }
}

export const remindersOnPhone = () => typeof native()?.setReminders === 'function';
export const morningOnPhone = () => typeof native()?.morningSummary === 'function';
export const eveningOnPhone = () => typeof native()?.eveningSummary === 'function';
export const watchThreadsOnPhone = eveningOnPhone;
export const afternoonOnPhone = () => typeof native()?.afternoonCheck === 'function';
export const ownCheckOnPhone = () => typeof native()?.afternoonOwn === 'function';
export function takeNudgeAnswers() {
  if (typeof native()?.nudgeAnswers !== 'function') return [];
  try { const a = JSON.parse(native().nudgeAnswers()); return Array.isArray(a) ? a.filter((x) => x && typeof x.key === 'string') : []; } catch { return []; }
}
export function nudgeAnswersDone(keys) { if (typeof native()?.nudgeAnswersDone === 'function') native().nudgeAnswersDone(JSON.stringify(keys)); }

export function pushReminders(plan) {
  if (remindersOnPhone()) native().setReminders(JSON.stringify(plan));
}

export function takeReminderTaps() {
  if (typeof native()?.reminderTaps !== 'function') return [];
  try {
    const taps = JSON.parse(native().reminderTaps());
    return Array.isArray(taps) ? taps.filter((t) => t && typeof t.key === 'string') : [];
  } catch { return []; }
}

export function reminderTapsDone(keys) {
  if (keys.length && typeof native()?.reminderTapsDone === 'function') native().reminderTapsDone(JSON.stringify(keys));
}

export const exactRemindersAllowed = () => (typeof native()?.exactAlarmsAllowed === 'function' ? native().exactAlarmsAllowed() === true : null);

export function askExactReminders() {
  if (typeof native()?.askExactAlarms === 'function') native().askExactAlarms();
}

export function recordingInProgress(on) {
  if (typeof native()?.recordingStarted !== 'function') { keepScreenOn(on); return null; }
  if (!on) { native().recordingStopped(); return null; }
  const result = native().recordingStarted();
  return result === 'ok' ? null : result;
}

let wantAwake = false;
let wakeLock = null;
let asking = false;
export async function keepScreenOnAgain() {
  if (!wantAwake || wakeLock || asking || !globalThis.navigator?.wakeLock || document.visibilityState !== 'visible') return;
  asking = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    lock.onrelease = () => { if (wakeLock === lock) wakeLock = null; };
    wakeLock = lock;
    if (!wantAwake) { lock.release().catch(() => {}); wakeLock = null; }
  } catch { wakeLock = null; }
  finally { asking = false; }
}
function keepScreenOn(on) {
  if (!globalThis.navigator?.wakeLock) return;
  wantAwake = Boolean(on);
  if (on) {
    keepScreenOnAgain();
  } else if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}
