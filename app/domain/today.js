import { localDate } from '../core/dates.js';
import { inTag, movedInto, taskTagOf } from './folders.js';

const OPEN = new Set(['open', 'in_progress']);

export function greetingWord(hour) {
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function byDue(today) {
  const rank = (a) => (!a.due_date ? 2 : a.due_date < today ? 0 : 1);
  const high = (a) => (a.priority === 'high' ? 0 : 1);
  return (a, b) => rank(a) - rank(b)
    || high(a) - high(b)
    || (a.due_date ?? '').localeCompare(b.due_date ?? '')
    || (a.due_time ?? '').localeCompare(b.due_time ?? '');
}

export function dueCounts(actions, today) {
  const n = { today: 0, overdue: 0, noDate: 0, later: 0 };
  for (const a of actions) {
    if (!OPEN.has(a.status)) continue;
    if (!a.due_date) n.noDate += 1;
    else if (a.due_date < today) n.overdue += 1;
    else if (a.due_date === today) n.today += 1;
    else n.later += 1;
  }
  return n;
}

export function dueLine({ today, overdue, noDate }) {
  return [[today, 'today'], [overdue, 'overdue'], [noDate, 'no date']]
    .filter(([k]) => k > 0).map(([k, word]) => `${k} ${word}`).join(' · ');
}

export function onTag({ recordings, actions, tag, liveIds }) {
  if (!tag) return { recordings, actions };
  const tagOf = new Map(recordings.map((r) => [r.id, r.folder_id ?? null]));
  const moved = movedInto(tag, actions, recordings, liveIds);
  return {
    recordings: recordings.filter((r) => inTag(r.folder_id, tag, liveIds) || moved.has(r.id)),
    actions: actions.filter((a) => inTag(taskTagOf(a, tagOf.get(a.recording_id), liveIds), tag, liveIds)),
  };
}

export function todayNumbers({ recordings, actions, now = new Date(), limit = 12 }) {
  const today = localDate(now);
  const todays = recordings.filter((r) => r.local_date === today);
  const open = actions.filter((a) => OPEN.has(a.status)).sort(byDue(today));
  const due = open.filter((a) => a.due_date && a.due_date <= today);
  return {
    greeting: greetingWord(now.getHours()),
    today,
    openCount: open.length,
    dueCount: due.length,
    counts: dueCounts(actions, today),
    recordingsToday: todays.length,
    minutesToday: Math.round(todays.reduce((sum, r) => sum + (r.duration_ms ?? 0), 0) / 60000),
    tasks: due.slice(0, limit),
  };
}
