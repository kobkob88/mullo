import { getAction, setActionStatus, addAction, setActionExpected, setActionCheckin } from './actions.js';
import { ownItems, ownPlan, askable } from './checkin.js';
import { listRecordings } from './recordings.js';
import { applyProposal, dismissProposalTask, answerRepeat, undoProposal, answerMaybe } from './effects.js';
import { watchIdOf } from './effects-result.js';
import { localDate, addDays } from '../core/dates.js';

const OPEN = new Set(['open', 'in_progress']);
export const THIRD = 2;

export const expectedOf = (a) => (a?.payload?.expected && typeof a.payload.expected === 'object' ? a.payload.expected : null);

export function thingOf(label) {
  const m = /^get\s+(.+?)\s+from\s+.+$/i.exec(String(label ?? '').trim());
  return m ? m[1] : String(label ?? '').trim();
}

export function questionOf(a, today) {
  const e = expectedOf(a);
  const thing = thingOf(a.label);
  if (!e) return `${a.label}?`;
  if (a.due_date === today) return `Should have received ${thing} today. Received?`;
  return `Still waiting on ${thing} from ${e.who}. Received?`;
}

export function waitingItems(actions, today, { at } = {}) {
  const owed = (actions ?? [])
    .filter((a) => OPEN.has(a.status) && expectedOf(a) && a.due_date && a.due_date <= today)
    .filter((a) => !expectedOf(a).stop && !(expectedOf(a).next && expectedOf(a).next > today))
    .sort((x, y) => x.due_date.localeCompare(y.due_date) || String(x.label).localeCompare(String(y.label)))
    .map((a) => {
      const e = expectedOf(a);
      const asks = Number.isInteger(e.asks) ? e.asks : 0;
      const text = asks >= THIRD ? `Still no ${thingOf(a.label)} from ${e.who}?` : questionOf(a, today);
      return { task: a.id, title: `${e.who} · ${thingOf(a.label)}`, text, third: asks >= THIRD, due: a.due_date, asks };
    });
  return [...owed, ...ownItems(actions, today, { at })];
}

export function nudgeLine(items) {
  if (!items.length) return null;
  if (items.length > 1) return `${items.length} quick questions`;
  return items[0].own ? items[0].title : items[0].text;
}

export const AFTERNOON_MAX = 20;
export function afternoonItems(actions, { own = false, at, today = localDate() } = {}) {
  const owed = (actions ?? [])
    .filter((a) => OPEN.has(a.status) && expectedOf(a) && a.due_date && !expectedOf(a).stop)
    .map((a) => {
      const e = expectedOf(a);
      const asks = Number.isInteger(e.asks) ? e.asks : 0;
      return {
        task: a.id, title: `${e.who} · ${thingOf(a.label)}`, due: a.due_date, ...(e.next ? { next: e.next } : {}),
        today: `Should have received ${thingOf(a.label)} today. Received?`,
        late: asks >= THIRD ? `Still no ${thingOf(a.label)} from ${e.who}?` : `Still waiting on ${thingOf(a.label)} from ${e.who}. Received?`,
        third: asks >= THIRD,
      };
    });
  return [...owed, ...(own ? ownPlan(actions, today, { at }) : [])]
    .sort((x, y) => x.due.localeCompare(y.due))
    .slice(0, AFTERNOON_MAX);
}

export async function waitingAnswer(taskId, answer, { now = new Date() } = {}) {
  const task = await getAction(taskId);
  if (!task || !OPEN.has(task.status)) return { ok: false, error: 'Already handled.' };
  const e = expectedOf(task);
  const today = localDate(now);
  if (!e) {
    if (!askable(task)) return { ok: false, error: 'Already handled.' };
    if (answer === 'received') return setActionStatus(task, 'done', { reason: 'done (the afternoon check)' });
    if (answer === 'not_yet') return setActionCheckin(task, { next: addDays(today, 1) }, { reason: 'not yet (the afternoon check)' });
    return { ok: false, error: 'Unknown answer.' };
  }
  const put = (next) => setActionExpected(task, { ...e, ...next }, { reason: `waiting: ${answer.replace('_', ' ')}` });
  if (answer === 'received') return setActionStatus(task, 'done', { reason: 'received (the afternoon check)' });
  if (answer === 'not_yet') return put({ asks: (Number.isInteger(e.asks) ? e.asks : 0) + 1, next: addDays(today, 1) });
  if (answer === 'stop') return put({ stop: true });
  if (answer === 'follow_up') {
    const made = await addAction(task.recording_id, {
      label: `Follow up with ${e.who} about ${thingOf(task.label)}`, type: 'draft_email', due_date: today,
      context: `Still waiting: ${task.label}`, origin: 'manual',
    }, { reason: 'follow-up from the afternoon check' });
    const stopped = await put({ stop: true, follow_up: made?.row?.id ?? made?.id ?? null });
    return { ok: stopped.ok !== false, draftTask: made?.row?.id ?? made?.id ?? null };
  }
  return { ok: false, error: 'Unknown answer.' };
}

export async function answerAsk(note, ask, answer) {
  const rec = (await listRecordings()).find((r) => watchIdOf(r) === note);
  if (!rec) return { ok: false, error: 'That note is not here yet.' };
  return answerAskOn(rec, ask, answer);
}

export async function answerAskOn(rec, ask, answer) {
  const [kind, taskId] = String(ask ?? '').split(':');
  if (kind === 'c') {
    const p = (rec.effects?.proposals ?? []).find((x) => x.state === 'waiting' && (x.tasks ?? []).some((t) => t.id === taskId));
    if (!p) return { ok: false, error: 'Already handled.' };
    return answer === 'yes' ? applyProposal(rec.id, p.id, { taskIds: [taskId] }) : dismissProposalTask(rec.id, p.id, taskId);
  }
  if (kind === 'u') {
    if (answer !== 'yes') return { ok: true, same: true };
    const p = (rec.effects?.proposals ?? []).find((x) => x.state === 'closed_auto' && (x.tasks ?? []).some((t) => t.id === taskId));
    if (!p) return { ok: false, error: 'Already handled.' };
    return undoProposal(rec.id, p.id);
  }
  if (kind === 'r') {
    const r = (rec.effects?.repeats ?? []).find((x) => x.state === 'waiting' && x.task_id === taskId);
    if (!r) return { ok: false, error: 'Already handled.' };
    return answerRepeat(rec.id, r.id, answer === 'yes' ? 'yes' : 'no');
  }
  if (kind === 'm') {
    if (rec.effects?.maybe?.id !== taskId) return { ok: false, error: 'Already handled.' };
    return answerMaybe(rec.id, answer === 'yes' ? 'yes' : 'no');
  }
  return { ok: false, error: 'Unknown question.' };
}
