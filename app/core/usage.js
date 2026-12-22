import { disk } from './disk.js';
import { localDate } from './dates.js';

export const monthKey = (date = localDate()) => date.slice(0, 7);
const key = (month) => `echo:usage:${month}`;

export function countQuestion(today = localDate()) {
  const k = key(monthKey(today));
  const cur = disk.get(k, { questions: 0 });
  disk.set(k, { ...cur, questions: (cur.questions ?? 0) + 1 });
}

export const COUNTED_SOURCES = ['device', 'watch'];

export function monthUsage(recordings, today = localDate()) {
  const month = monthKey(today);
  const minutes = recordings
    .filter((r) => COUNTED_SOURCES.includes(r.source) && r.local_date?.startsWith(month))
    .reduce((sum, r) => sum + (r.duration_ms ?? 0), 0) / 60_000;
  const questions = disk.get(key(month), { questions: 0 }).questions ?? 0;
  const [y, m] = month.split('-').map(Number);
  const resets = new Date(y, m, 1);
  return {
    minutes,
    questions,
    resets,
  };
}
