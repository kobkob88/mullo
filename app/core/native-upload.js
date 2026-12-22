const native = () => globalThis.MulloNative ?? null;
export const nativeUploadAvailable = () => typeof native()?.uploadStart === 'function';

const ask = async (op, ...args) => {
  try { return JSON.parse(await native()[op](...args)); } catch { return null; }
};

const PIECE = 384 * 1024;
function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

let made = 0;
const newId = () => { made += 1; return `u${Date.now().toString(36)}${made}${Math.random().toString(36).slice(2, 6)}`; };

export async function startNativeUpload(blob, { options, headers = {}, handed = async () => {} }) {
  if (!nativeUploadAvailable()) return null;
  const id = newId();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (!bytes.length) return null;
  try {
    for (let at = 0; at < bytes.length; at += PIECE) {
      if (!(await native().uploadPut(id, base64(bytes.subarray(at, at + PIECE)), at === 0))) return null;
    }
  } catch { return null; }
  await handed(id);
  const started = await ask('uploadStart', id, JSON.stringify({ options, mime: blob.type || 'audio/mp4', headers }));
  return started?.state === 'sending' || started?.state === 'done' ? id : null;
}

export async function nativeUploadState(id) {
  if (!nativeUploadAvailable() || !id) return { state: 'unknown' };
  return (await ask('uploadResult', String(id))) ?? { state: 'unknown' };
}

export async function waitNativeUpload(id, { pollMs = 1000, giveUpMs = 20 * 60_000, wait = (ms) => new Promise((r) => { setTimeout(r, ms); }), now = Date.now } = {}) {
  const begun = now();
  for (;;) {
    const st = await nativeUploadState(id);
    if (st.state !== 'sending' || now() - begun > giveUpMs) return st;
    await wait(pollMs);
  }
}

export const uploadPrefsAvailable = () => typeof native()?.uploadPrefs === 'function';
export function pushUploadPrefs(prefs) {
  if (!uploadPrefsAvailable()) return;
  try { Promise.resolve(native().uploadPrefs(prefs ? JSON.stringify(prefs) : '')).catch(() => {}); } catch {  }
}

export const watchPrefsAvailable = () => typeof native()?.watchPrefs === 'function';
export function pushWatchPrefs(prefs) {
  if (!watchPrefsAvailable()) return;
  try { Promise.resolve(native().watchPrefs(prefs ? JSON.stringify(prefs) : '')).catch(() => {}); } catch {  }
}

export async function nativeUploads() {
  if (!nativeUploadAvailable() || typeof native().uploads !== 'function') return [];
  const list = await ask('uploads');
  return Array.isArray(list) ? list.filter((u) => u && typeof u.id === 'string') : [];
}

export function forgetNativeUpload(id) {
  if (!nativeUploadAvailable() || !id || typeof native().uploadForget !== 'function') return;
  Promise.resolve().then(() => native().uploadForget(String(id))).catch(() => {});
}

export function cancelNativeUpload(id) {
  if (!nativeUploadAvailable() || !id) return;
  if (typeof native().uploadCancel !== 'function') { forgetNativeUpload(id); return; }
  Promise.resolve().then(() => native().uploadCancel(String(id))).catch(() => {});
}

export function asAnswer(st) {
  const status = Number(st?.status) || 0;
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() { try { return JSON.parse(st.body ?? ''); } catch { return null; } },
  };
}
