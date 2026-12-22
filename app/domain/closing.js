import { disk } from '../core/disk.js';
import { localDate, parseLocalDate } from '../core/dates.js';
import { EMAIL } from './report.js';

const KEY = 'echo:closing-seen';

export function closingDate(plan) {
  const d = plan?.closing?.date;
  return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

export function closingBannerState({ plan, today = localDate(), seenOn = disk.get(KEY, null) }) {
  const date = closingDate(plan);
  return date && seenOn !== today ? { show: true, date } : { show: false };
}

export function closingWords(date) {
  const day = parseLocalDate(date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  return `Mullo is closing on ${day}. Your notes stay on this device, and Mullo's AI stops that day. To keep a copy elsewhere, use Share on a note, or write to ${EMAIL}.`;
}

export function putClosingAway(today = localDate()) { disk.set(KEY, today); }
