import { moodOf, afterJob } from '../domain/mood.js';
import { isRunning } from '../domain/jobs.js';
import { watchNotesWorking } from '../capture/watch-inbox.js';

let last = null;

export function noteJobDone(payload) {
  const next = afterJob(payload);
  if (next) last = next;
  else if (last?.id === payload.recordingId) last = null;
}

export function noteOpened(recordingId) {
  if (last?.id === recordingId) last = null;
}

export function appMood(recordings, { listening = false } = {}) {
  const running = new Set(recordings.filter((r) => isRunning(r.id)).map((r) => r.id));
  return moodOf({ listening, online: navigator.onLine, recordings, running, last, elsewhere: watchNotesWorking() });
}
