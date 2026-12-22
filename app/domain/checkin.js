import { localDate, addDays } from '../core/dates.js';

const OPEN = new Set(['open', 'in_progress']);
export const OWN_MAX = 3;
const DAYS_AHEAD = 7;
const FRESH_MIN = 120;
const WORDS = { yes: 'Yes', no: 'Not yet', yesSaid: 'Done ✓' };
const AGAIN = 'Asking again tomorrow';
const LAST = 'It stays on your list';

const VERBS = new Set(('add answer apply approve arrange ask assemble assign attach back bake book bring build buy call cancel change charge '
  + 'check choose clean clear close collect compare complete confirm contact cook copy count create cut decide '
  + 'deliver deposit design discuss download draft drive drop edit email empty enter exchange explain feed file fill find finish '
  + 'fix follow forward get give go grab hang help hire install invite invoice join keep learn leave let load log look mail '
  + 'make measure meet message move notify open order organize pack paint park pay phone pick place plan post practice '
  + 'prepare print process publish pull purchase put read receive record refill register remind remove renew rent repair replace reply report '
  + 'request reschedule research reserve return review schedule sell send set share ship show sign sort speak start stop '
  + 'submit switch take talk tell test text throw tidy transfer try turn update upgrade upload use verify visit wash watch water wrap write').split(' '));
const YOURS = { my: 'your', me: 'you', i: 'you', "i'm": "you're", mine: 'yours', myself: 'yourself' };

export function didYou(label) {
  const text = String(label ?? '').trim().replace(/[.?!\s]+$/, '');
  const first = /^[A-Za-z]+(?=\s)/.exec(text)?.[0];
  if (!first || !VERBS.has(first.toLowerCase())) return null;
  const rest = text.slice(first.length)
    .replace(/(?<![\w'’-])(?:my|me|mine|myself|i['’]m|i(?=\s+[a-z]))(?![\w'’-])/gi, (w) => (w === 'MY' || w === 'ME' ? w : YOURS[w.toLowerCase().replace('’', "'")]));
  return `Did you ${first.toLowerCase()}${rest}?`;
}

export function askable(a) {
  return OPEN.has(a?.status) && Boolean(a.due_date) && !a.payload?.expected && !a.repeat && !a.payload?.draft?.shared_at
    && Boolean(String(a.label ?? '').trim());
}

export function firstDay(a, at = '15:00') {
  const [h, m] = at.split(':').map(Number);
  const soon = h * 60 + m - FRESH_MIN;
  const next = addDays(a.due_date, 1);
  const time = /^(\d{2}):(\d{2})$/.exec(a.due_time ?? '');
  if (time && Number(time[1]) * 60 + Number(time[2]) > soon) return next;
  const said = new Date(Date.parse(a.created_at ?? ''));
  if (!Number.isNaN(said.getTime()) && localDate(said) === a.due_date && said.getHours() * 60 + said.getMinutes() > soon) return next;
  return a.due_date;
}

const RANK = { high: 0, medium: 1, low: 3 };
const byWeight = (x, y) => (RANK[x.priority] ?? 2) - (RANK[y.priority] ?? 2)
  || String(x.due_time ?? '99').localeCompare(String(y.due_time ?? '99'))
  || String(x.created_at ?? '').localeCompare(String(y.created_at ?? ''));

function wordsFor(a, day) {
  const asked = didYou(a.label);
  const line = (s) => (asked ? s : `${s}. Done?`);
  return { title: asked ?? String(a.label).trim(), first: line(day === a.due_date ? 'Due today' : 'Due yesterday'), last: line('Still open') };
}

export function ownItems(actions, today, { at } = {}) {
  return (actions ?? [])
    .filter(askable)
    .map((a) => ({ a, day: firstDay(a, at) }))
    .filter(({ a, day }) => day <= today && today <= addDays(day, 1) && !(a.payload?.checkin?.next > today))
    .sort((x, y) => byWeight(x.a, y.a))
    .slice(0, OWN_MAX)
    .map(({ a, day }) => {
      const w = wordsFor(a, day);
      return { task: a.id, title: w.title, text: today === day ? w.first : w.last, third: false, due: a.due_date, asks: 0, own: true, ...WORDS, noSaid: today > day ? LAST : AGAIN };
    });
}

export function ownPlan(actions, today, { at } = {}) {
  const days = new Map();
  for (const a of (actions ?? []).filter(askable).sort(byWeight)) {
    const day = firstDay(a, at);
    if (addDays(day, 1) < today || day > addDays(today, DAYS_AHEAD)) continue;
    const list = days.get(day) ?? [];
    if (list.length < OWN_MAX) days.set(day, [...list, a]);
  }
  return [...days].flatMap(([day, list]) => list.map((a) => {
    const w = wordsFor(a, day);
    const next = a.payload?.checkin?.next;
    return { task: a.id, title: w.title, due: day, ...(next ? { next } : {}), today: w.first, late: w.last, third: false, own: true, until: addDays(day, 1), ...WORDS, noSaid: AGAIN, noLast: LAST };
  }));
}
