import { db } from './db.js';
import { newId } from './ids.js';

export const MAX_AUDIO_BYTES = 200 * 1024 * 1024;
export const AUDIO_TYPES = /^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|aac)/;

export async function saveAudio(blob, { recordingId, durationMs, supersedes = null }) {
  if (!AUDIO_TYPES.test(blob.type || '')) throw new Error(`Unsupported audio type: ${blob.type || 'unknown'}`);
  if (blob.size > MAX_AUDIO_BYTES) throw new Error('Recording is too large to store');
  const id = newId();
  await db.putBlob(id, blob);
  const res = await db.put('audio_files', {
    id,
    recording_id: recordingId,
    mime: blob.type,
    bytes: blob.size,
    duration_ms: durationMs ?? null,
    supersedes,
    storage: 'device',
  });
  return res.row;
}

let remote = null;
export function setRemoteAudio(source) { remote = source; }

export async function audioUrl(fileId) {
  const blob = await db.getBlob(fileId);
  return blob ? URL.createObjectURL(blob) : null;
}

export async function audioInAccount(fileId) {
  if (!remote?.available() || await db.getBlob(fileId)) return false;
  const file = await db.get('audio_files', fileId);
  return Boolean(file) && file.storage !== 'removed';
}

export async function audioBlob(fileId) {
  const here = await db.getBlob(fileId);
  if (here || !(await audioInAccount(fileId))) return here;
  return remote.fetch(fileId);
}

export async function audioFilesFor(recordingId) {
  return db.list('audio_files', (f) => f.recording_id === recordingId);
}

export async function forgetAudio(fileId, { intent, batch }) {
  return db.remove('audio_files', fileId, { intent, batch });
}

export async function listAudioFiles() {
  return db.list('audio_files');
}

export async function moveAudio(file, recordingId, { reason, batch } = {}) {
  return db.put('audio_files', { id: file.id, recording_id: recordingId }, { expected: file.updated_at, reason, batch });
}

export async function removeAudioBytes(file, { reason, batch } = {}) {
  const res = await db.put('audio_files', {
    id: file.id, storage: 'removed', removed_at: new Date().toISOString(),
  }, { expected: file.updated_at, reason, batch });
  if (res.ok) await db.dropBlob(file.id, { intent: 'removed audio to free space' });
  return res;
}

export async function removeAudioEverywhere(file, { reason, batch } = {}) {
  const res = await removeAudioBytes(file, { reason, batch });
  if (res.ok) remote?.forget?.([file.id]);
  return res;
}

export async function unreferencedAudio() {
  const [blobs, files] = await Promise.all([db.listBlobs(), db.list('audio_files')]);
  const known = new Set(files.map((f) => f.id));
  return blobs.filter((b) => !known.has(b.id));
}

export async function dropUnreferencedAudio({ everywhere = false } = {}) {
  const gone = await unreferencedAudio();
  for (const b of gone) await db.dropBlob(b.id, { intent: 'freed the audio of deleted recordings' });
  if (everywhere) remote?.forget?.(gone.map((b) => b.id));
  return { count: gone.length, bytes: gone.reduce((n, b) => n + b.bytes, 0) };
}
