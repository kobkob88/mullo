import { addDays, localDate } from '../core/dates.js';
import { cleanRepeat, rruleOf } from './repeat.js';

export const DRAFT_KIND = { draft_email: 'email', send_message: 'message' };

export function draftOf(action) {
  const d = action?.payload?.draft;
  if (!d || typeof d !== 'object' || !String(d.body ?? '').trim()) return null;
  const kind = DRAFT_KIND[action.type] ?? (d.kind === 'message' ? 'message' : 'email');
  return {
    kind,
    to: kind === 'email' && typeof d.to === 'string' ? d.to : '',
    subject: kind === 'email' && d.subject ? String(d.subject) : null,
    body: String(d.body),
    made_at: d.made_at ?? null,
    edited_at: d.edited_at ?? null,
  };
}

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;
export function addressIn(...texts) {
  const found = new Set(texts.flatMap((t) => String(t ?? '').match(EMAIL) ?? []).map((a) => a.toLocaleLowerCase()));
  return found.size === 1 ? [...found][0] : '';
}

export function draftRequest(action) {
  const kind = DRAFT_KIND[action.type] ?? 'email';
  return [
    `Write the ${kind} this task needs, from this note: "${action.label}".`,
    action.context ? `About it: ${action.context}` : null,
    'Write it in the language the note is in.',
    kind === 'email' ? 'Do not put an email address anywhere in it.' : null,
  ].filter(Boolean).join(' ');
}

export function emailParts(action) {
  const d = draftOf(action);
  if (d) return { to: d.to, subject: d.subject ?? action.label, body: d.body };
  const e = action.payload?.email ?? {};
  return {
    to: e.to ?? '',
    subject: e.subject ?? action.label,
    body: e.body ?? action.context ?? '',
  };
}

export function emailLink(action) {
  return mailtoLink(emailParts(action));
}

export function mailtoLink({ to = '', subject = '', body = '' }) {
  const q = new URLSearchParams();
  if (subject) q.set('subject', subject);
  if (body) q.set('body', body);
  return `mailto:${encodeURIComponent(to ?? '')}?${q.toString().replace(/\+/g, '%20')}`;
}

export function messageText(action) {
  const d = draftOf(action);
  if (d) return d.body;
  return action.payload?.message?.body ?? action.payload?.message?.text ?? action.label;
}

export function whatsappLink(text) {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function icsEscape(text) {
  return String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

export function icsFold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const compactDate = (d) => d.replace(/-/g, '');

export function reminderDate(action, today = localDate()) {
  return action.due_date ?? addDays(today, 1);
}

export const EVENT_MINUTES = 60;
export function eventOf(action, today = localDate()) {
  const repeat = action.due_date ? cleanRepeat(action.repeat, action.repeat?.start) : null;
  const time = action.due_date && /^\d{2}:\d{2}$/.test(action.due_time ?? '') ? action.due_time : null;
  return {
    date: repeat && repeat.start <= action.due_date ? repeat.start : reminderDate(action, today),
    time, minutes: time ? EVENT_MINUTES : null, rrule: rruleOf(repeat),
  };
}

const plusMinutes = (day, time, minutes) => {
  const [hh, mm] = time.split(':').map(Number);
  const total = hh * 60 + mm + minutes;
  const d = addDays(day, Math.floor(total / 1440));
  const t = total % 1440;
  return `${compactDate(d)}T${String(Math.floor(t / 60)).padStart(2, '0')}${String(t % 60).padStart(2, '0')}00`;
};

export function buildIcs(action, { today = localDate(), now = new Date() } = {}) {
  const ev = eventOf(action, today);
  const day = ev.date;
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Mullo//Action items//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${action.id}@mullo`,
    `DTSTAMP:${stamp}`,
    ...(ev.time
      ? [`DTSTART:${plusMinutes(day, ev.time, 0)}`, `DTEND:${plusMinutes(day, ev.time, ev.minutes)}`]
      : [`DTSTART;VALUE=DATE:${compactDate(day)}`, `DTEND;VALUE=DATE:${compactDate(addDays(day, 1))}`]),
    ev.rrule,
    `SUMMARY:${icsEscape(action.label)}`,
    action.context ? `DESCRIPTION:${icsEscape(action.context)}` : null,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${icsEscape(action.label)}`,
    ev.time ? 'TRIGGER;RELATED=START:PT0M' : 'TRIGGER;RELATED=START:PT9H',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].filter(Boolean);
  return `${lines.map(icsFold).join('\r\n')}\r\n`;
}

export function icsFilename(action) {
  const safe = action.label.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40);
  return `${safe || 'reminder'}.ics`;
}

const dashed = (compact) => compact.replace(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?$/,
  (_, y, mo, d, hh, mm, ss) => (hh ? `${y}-${mo}-${d}T${hh}:${mm}:${ss}` : `${y}-${mo}-${d}`));

export function eventDetails(action, link = null) {
  return [action.context, link ? `From Mullo: ${link}` : null].filter(Boolean).join('\n\n');
}

function eventSpan(action, today) {
  const ev = eventOf(action, today);
  return ev.time
    ? { ev, start: plusMinutes(ev.date, ev.time, 0), end: plusMinutes(ev.date, ev.time, ev.minutes) }
    : { ev, start: compactDate(ev.date), end: compactDate(addDays(ev.date, 1)) };
}

export function googleCalendarUrl(action, { link = null, today = localDate() } = {}) {
  const { ev, start, end } = eventSpan(action, today);
  const q = new URLSearchParams({ action: 'TEMPLATE', text: action.label, dates: `${start}/${end}` });
  const details = eventDetails(action, link);
  if (details) q.set('details', details);
  if (ev.rrule) q.set('recur', ev.rrule);
  return `https://calendar.google.com/calendar/render?${q}`;
}

export function outlookCalendarUrl(action, { link = null, today = localDate() } = {}) {
  const { ev, start, end } = eventSpan(action, today);
  const q = new URLSearchParams({ path: '/calendar/action/compose', rru: 'addevent', subject: action.label, startdt: dashed(start), enddt: dashed(end) });
  if (!ev.time) q.set('allday', 'true');
  const details = eventDetails(action, link);
  if (details) q.set('body', details);
  return `https://outlook.live.com/calendar/0/action/compose?${q}`;
}

export const ONE_TAP_LABEL = {
  draft_email: '✉️ Email',
  send_message: '💬 Send',
  create_reminder: '📅 Calendar',
};
