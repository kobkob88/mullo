import { getRecording, findByExternal, findByWatchId } from './recordings.js';

let running = 0;
let idle = [];
let started = [];

export function importStarted() { running += 1; started.splice(0).forEach((f) => f()); }
export function importDone() {
  running = Math.max(0, running - 1);
  if (running === 0) idle.splice(0).forEach((f) => f());
}
export async function trackImport(fn) {
  importStarted();
  try { return await fn(); } finally { importDone(); }
}

export const lookupNote = async (id) =>
  (await getRecording(id)) ?? (await findByWatchId(id)) ?? (await findByExternal('device', id));
const lookup = lookupNote;

function settle({ ms, grace }) {
  return new Promise((resolve) => {
    let timer;
    const finish = () => { clearTimeout(timer); resolve(); };
    if (running > 0) { idle.push(finish); timer = setTimeout(finish, ms); return; }
    started.push(() => { clearTimeout(timer); idle.push(finish); timer = setTimeout(finish, ms); });
    timer = setTimeout(finish, grace);
  });
}

export async function findNote(id, { ms = 10_000, grace = 1_200, onWait = null } = {}) {
  let rec = await lookup(id);
  if (rec) return rec;
  onWait?.();
  const t0 = Date.now();
  while (!rec && Date.now() - t0 < ms) {
    await settle({ ms: ms - (Date.now() - t0), grace });
    rec = await lookup(id);
    if (!rec && running === 0) break;
  }
  return rec;
}
