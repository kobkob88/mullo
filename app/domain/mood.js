export const MOODS = ['idle', 'listening', 'mulling', 'ready', 'silent', 'offline'];

export function moodOf({ listening = false, online = true, recordings = [], running = new Set(), last = null, elsewhere = [] } = {}) {
  if (listening) return { mood: 'listening', recording: null };
  const busy = recordings.filter((r) => running.has(r.id));
  const waiting = recordings.filter((r) => r.transcribe_job && !running.has(r.id));
  if (!online && (busy.length || waiting.length)) return { mood: 'offline', recording: busy[0] ?? waiting[0] };
  if (busy.length) return { mood: 'mulling', recording: busy[0] };
  if (online && elsewhere.length) return { mood: 'mulling', recording: null, watchNote: elsewhere[0] };
  const done = last && recordings.find((r) => r.id === last.id);
  if (done) return { mood: last.kind, recording: done };
  return { mood: 'idle', recording: null };
}

export function afterJob({ recordingId, ok, silent, offline, transcribeError, aiError }) {
  if (silent) return { id: recordingId, kind: 'silent' };
  if (ok && !offline && !transcribeError && !aiError) return { id: recordingId, kind: 'ready' };
  return null;
}
