import { emit } from '../core/bus.js';

const sending = new Set();

export function markUploading(recordingId, on) {
  const had = sending.has(recordingId);
  if (on) sending.add(recordingId); else sending.delete(recordingId);
  if (had !== Boolean(on)) emit('uploading', { recordingId, on: Boolean(on) });
}

const SPEECH_KEEP = 20;
const speechMaps = new Map();
export function rememberSpeech(recordingId, speech) {
  if (!speech || !Array.isArray(speech.ranges) || !(speech.duration_ms > 0)) return;
  speechMaps.delete(recordingId);
  speechMaps.set(recordingId, { ranges: speech.ranges, duration_ms: speech.duration_ms });
  while (speechMaps.size > SPEECH_KEEP) speechMaps.delete(speechMaps.keys().next().value);
}
export const recalledSpeech = (recordingId) => speechMaps.get(recordingId) ?? null;

export function waitsForInternet(rec) {
  if (!rec || rec.status !== 'transcribing' || rec.transcribe_job?.phone) return false;
  return globalThis.navigator?.onLine === false;
}

export function isUploading(rec) {
  if (!rec || rec.status !== 'transcribing') return false;
  if (sending.has(rec.id)) return true;
  const job = rec.transcribe_job;
  return Boolean(job?.upload && !job.id && !job.phone);
}
