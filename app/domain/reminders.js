import { listedActions, getAction, setActionStatus, setActionWhen, validTime } from './actions.js';
import { listRecordings } from './recordings.js';
import { draftOf } from './one-tap.js';
import { getSettings } from '../core/settings.js';
import { localDate, localTime } from '../core/dates.js';
import { pushReminders, takeReminderTaps, reminderTapsDone, remindersOnPhone } from '../core/native.js';
import { cleanRepeat, daysFrom, isDay } from './repeat.js';
import { wrapupItems, eveningItems } from './wrapup.js';
import { allRequests } from './agent.js';
import { afternoonItems, waitingAnswer, answerAsk } from './waiting.js';
import { takeNudgeAnswers, nudgeAnswersDone, ownCheckOnPhone } from '../core/native.js';

export const MAX_REMINDERS = 64;
const OPEN = new Set(['open', 'in_progress']);

export const REPEAT_AHEAD = 14;
export const occurrenceOf = (key) => {
  const [id, day] = String(key ?? '').split('@');
  return { id, day: isDay(day) ? day : null };
};
export function reminderPlan(actions, titleOf = () => null, now = new Date()) {
  const nowKey = `${localDate(now)}T${localTime(now)}`;
  return actions
    .filter((a) => OPEN.has(a.status) && a.due_date && validTime(a.due_time))
    .flatMap((a) => {
      const one = {
        text: `${draftOf(a) ? 'Draft ready: ' : ''}${String(a.label ?? '')}`.slice(0, 300),
        from: a.recording_id ? (titleOf(a.recording_id) || null) : null,
      };
      const repeat = cleanRepeat(a.repeat, a.repeat?.start);
      if (!repeat) return [{ id: a.id, at: `${a.due_date}T${a.due_time}`, ...one }];
      return daysFrom(repeat, a.due_date, REPEAT_AHEAD).map((day) => ({ id: `${a.id}@${day}`, at: `${day}T${a.due_time}`, ...one }));
    })
    .filter((r) => r.at >= nowKey)
    .sort((x, y) => x.at.localeCompare(y.at))
    .slice(0, MAX_REMINDERS);
}

export const MORNING_MAX = 100;
export function morningPlan(actions) {
  return actions
    .filter((a) => OPEN.has(a.status) && isDay(a.due_date))
    .map((a) => ({ id: a.id, text: String(a.label ?? '').slice(0, 120), day: a.due_date, time: validTime(a.due_time) ? a.due_time : null }))
    .filter((t) => t.text.trim())
    .sort((x, y) => `${x.day}T${x.time ?? '99:99'}`.localeCompare(`${y.day}T${y.time ?? '99:99'}`))
    .slice(0, MORNING_MAX);
}

export async function syncReminders({ evening = false } = {}) {
  if (!remindersOnPhone()) return;
  const s = getSettings();
  let items = [];
  let morning = null;
  let night = null;
  let afternoon = null;
  const wantsEvening = evening && s.eveningOn;
  if (s.reminders || s.morningOn || wantsEvening || (evening && s.afternoonOn)) {
    const [actions, recordings, requests] = await Promise.all([listedActions(), listRecordings(), wantsEvening ? allRequests() : []]);
    const titles = new Map(recordings.map((r) => [r.id, r.title]));
    if (s.reminders) items = reminderPlan(actions, (id) => titles.get(id));
    if (s.morningOn) morning = { at: s.morningAt, tasks: morningPlan(actions) };
    if (wantsEvening) night = eveningPlan({ recordings, actions, requests, hidden: s.wrapupHidden, at: s.eveningAt });
    if (evening && s.afternoonOn) afternoon = { at: s.afternoonAt, items: afternoonItems(actions, { own: ownCheckOnPhone(), at: s.afternoonAt }) };
  }
  pushReminders({ on: s.reminders, hideOnLock: s.remindersHidden, items, morning, evening: night, ...(afternoon ? { afternoon } : {}) });
}

export async function applyNudgeAnswers() {
  const answers = takeNudgeAnswers();
  if (!answers.length) return 0;
  let written = 0;
  for (const a of answers) {
    const res = await (a.ask ? answerAsk(a.note, a.ask, a.answer) : waitingAnswer(a.task, a.answer)).catch(() => ({ ok: false }));
    if (res?.ok !== false) written += 1;
  }
  nudgeAnswersDone(answers.map((a) => a.key));
  return written;
}

export function eveningPlan({ recordings = [], actions = [], requests = [], hidden = {}, at = '19:00', now = Date.now() } = {}) {
  const items = wrapupItems({ recordings, actions, requests, hidden, now, keepLater: true });
  return { at, made: localDate(new Date(now)), items: eveningItems(items) };
}

export async function applyReminderTaps() {
  const taps = takeReminderTaps();
  if (!taps.length) return 0;
  let written = 0;
  const handled = [];
  for (const tap of taps) {
    handled.push(tap.key);
    const { id, day } = occurrenceOf(tap.id);
    const action = id ? await getAction(id) : null;
    if (!action || !OPEN.has(action.status)) continue;
    const res = tap.act === 'done'
      ? await setActionStatus(action, 'done', { reason: 'done from the reminder', day })
      : tap.act === 'snooze' && !day
        ? await setActionWhen(action, tap.date, tap.time, { reason: `snoozed to ${tap.date} ${tap.time}` })
        : { ok: tap.act === 'snooze' };
    if (res.ok !== false) written += 1;
  }
  reminderTapsDone(handled);
  return written;
}
