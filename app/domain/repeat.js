export const EVERY = ['day', 'week', 'month'];
export const MAX_COUNT = 366;
const MAX_SPAN_DAYS = 2 * 366;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const utc = (day) => Date.parse(`${day}T00:00:00Z`);
const iso = (t) => new Date(t).toISOString().slice(0, 10);
export const isDay = (v) => typeof v === 'string' && DAY.test(v) && iso(utc(v)) === v;

export function stepFrom(start, every, n) {
  if (every === 'day') return iso(utc(start) + n * 86_400_000);
  if (every === 'week') return iso(utc(start) + n * 7 * 86_400_000);
  const [y, m, d] = start.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return iso(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last)));
}

export function cleanRepeat(raw, start) {
  if (!raw || typeof raw !== 'object' || !EVERY.includes(raw.every) || !isDay(start)) return null;
  const count = Number.isInteger(raw.count) && raw.count >= 2 && raw.count <= MAX_COUNT ? raw.count : null;
  const until = !count && isDay(raw.until) && raw.until > start && utc(raw.until) - utc(start) <= MAX_SPAN_DAYS * 86_400_000 ? raw.until : null;
  if (raw.count != null && !count && !until && raw.until == null) return null;
  return { every: raw.every, count, until, start };
}

export function lastOf(r) {
  if (!r) return null;
  if (r.count) return stepFrom(r.start, r.every, r.count - 1);
  if (!r.until) return null;
  let n = 0;
  while (stepFrom(r.start, r.every, n + 1) <= r.until && n < MAX_COUNT) n += 1;
  return stepFrom(r.start, r.every, n);
}

export function timesOf(r) {
  if (!r) return null;
  if (r.count) return r.count;
  if (!r.until) return null;
  let n = 1;
  while (n < MAX_COUNT && stepFrom(r.start, r.every, n) <= r.until) n += 1;
  return n;
}

export function nextAfter(r, day) {
  if (!r || !isDay(day)) return null;
  const last = lastOf(r);
  for (let n = 0; n <= MAX_COUNT * 31; n += 1) {
    const d = stepFrom(r.start, r.every, n);
    if (last && d > last) return null;
    if (d > day) return d;
  }
  return null;
}

export function daysFrom(r, from, max = 14) {
  const out = [];
  if (!r || !isDay(from)) return out;
  const last = lastOf(r);
  for (let n = 0; out.length < max && n <= MAX_COUNT * 31; n += 1) {
    const d = stepFrom(r.start, r.every, n);
    if (last && d > last) break;
    if (d >= from) out.push(d);
  }
  return out;
}

export function rruleOf(r) {
  if (!r) return null;
  const freq = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY' }[r.every];
  const times = timesOf(r);
  return `RRULE:FREQ=${freq}${times ? `;COUNT=${times}` : ''}`;
}

export function describeRepeat(r, fmt = (d) => d) {
  if (!r) return '';
  const head = { day: 'Every day', week: 'Every week', month: 'Every month' }[r.every];
  const last = lastOf(r);
  if (!last) return head;
  return `${head} · ${fmt(r.start)} - ${fmt(last)}`;
}

export const repeatsEvery = (task) => (task?.due_date ? cleanRepeat(task.repeat, task.repeat?.start)?.every ?? null : null);
