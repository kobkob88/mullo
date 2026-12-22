import { disk } from './disk.js';

export const NEWEST = { build: 374, lines: 1 };

const READ = 'echo:whatsnew-read';
const DOT = 'echo:whatsnew-dot';

const seen = (key) => {
  try { return Number(disk.get(key, 0)) || 0; } catch { return 0; }
};
const keep = (key, build) => {
  try { disk.set(key, build); } catch {  }
};

export const unreadCount = (newest = NEWEST) => (seen(READ) >= newest.build ? 0 : newest.lines);

export const dotShows = (newest = NEWEST) => unreadCount(newest) > 0 && seen(DOT) < newest.build;

export function markDotSeen(newest = NEWEST) { keep(DOT, newest.build); }

export function markRead(newest = NEWEST) {
  keep(READ, newest.build);
  keep(DOT, newest.build);
}
