const native = () => globalThis.MulloNative ?? null;

const CHUNK_BYTES = 384 * 1024;

const EXT = {
  'audio/webm': 'webm', 'video/webm': 'webm',
  'audio/ogg': 'ogg', 'audio/opus': 'opus',
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/aac': 'aac',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav',
  'audio/flac': 'flac',
};

export function audioExt(mime) {
  const base = String(mime ?? '').split(';')[0].trim().toLowerCase();
  return EXT[base] ?? 'webm';
}

export function audioFileName({ title, date, part = 0, parts = 1, mime } = {}) {
  const base = String(title ?? '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).trim() || 'Mullo note';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date ?? '')) ? ` ${date}` : '';
  const which = parts > 1 ? ` part ${part + 1}` : '';
  return `${base}${day}${which}.${audioExt(mime)}`;
}

export const canSaveFiles = (n = native()) => ['saveFileBegin', 'saveFileAppend', 'saveFileFinish'].every((f) => typeof n?.[f] === 'function');

export function playerControls(n = native()) {
  const androidApp = typeof n?.setProKey === 'function';
  return androidApp && !canSaveFiles(n) ? 'nodownload' : null;
}

const notes = new Map();
export function nameAudio(entries) {
  notes.clear();
  for (const [url, about] of entries) notes.set(url, about);
}

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function saveAudio(url, { n = native() } = {}) {
  if (!canSaveFiles(n)) return 'unsupported';
  let id = '';
  try {
    const about = notes.get(url);
    const blob = about ? await about.blob() : null;
    if (!blob?.size) throw new Error('no audio');
    const mime = blob.type || 'audio/webm';
    id = n.saveFileBegin(audioFileName({ ...about, mime }), mime) || '';
    if (!id) throw new Error('refused');
    for (let at = 0; at < blob.size; at += CHUNK_BYTES) {
      const bytes = new Uint8Array(await blob.slice(at, at + CHUNK_BYTES).arrayBuffer());
      if (!n.saveFileAppend(id, toBase64(bytes))) throw new Error('refused');
    }
    if (!n.saveFileFinish(id)) throw new Error('refused');
    return 'saved';
  } catch {
    try { n.saveFileCancel?.(id); } catch {  }
    return 'failed';
  }
}
