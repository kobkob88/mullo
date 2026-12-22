import { mulloAccount } from '../core/account.js';
import { disk } from '../core/disk.js';
import { inPhoneApp } from '../core/native.js';

export const STEPS = ['watch_installed', 'watch_shortcut', 'no_watch', 'first_note_watch', 'first_note_phone', 'first_note_computer', 'paywall_opened'];
const FIRST_NOTES = new Set(['first_note_watch', 'first_note_phone', 'first_note_computer']);
const SENT_KEY = 'echo:funnel:sent';
const SETUP_KEY = 'echo:watch-setup';

let server = null;
let account = () => mulloAccount();
export function useFunnel(url, { signedIn } = {}) {
  server = url || null;
  if (signedIn) account = signedIn;
}

const userId = () => {
  try { return account()?.user?.()?.id ?? null; } catch { return null; }
};
const inFlight = new Set();

export async function sendStep(step) {
  try {
    if (!STEPS.includes(step) || !server) return false;
    const id = userId();
    if (!id) return false;
    const once = FIRST_NOTES.has(step);
    const key = `${id}:${step}`;
    if (once) {
      if (inFlight.has(key) || (disk.get(SENT_KEY, {})[id] ?? []).includes(step)) return false;
      inFlight.add(key);
    }
    try {
      await account().server(server, '/api/events', { step });
    } catch {
      return false;
    } finally {
      inFlight.delete(key);
    }
    if (once) {
      const all = disk.get(SENT_KEY, {});
      all[id] = [...new Set([...(all[id] ?? []), step])];
      disk.set(SENT_KEY, all);
    }
    return true;
  } catch {
    return false;
  }
}

export function noteSaved(source, { phoneApp = inPhoneApp() } = {}) {
  const step = source === 'watch' ? 'first_note_watch' : source === 'device' ? (phoneApp ? 'first_note_phone' : 'first_note_computer') : null;
  if (step) sendStep(step).catch(() => {});
}

export const paywallOpened = () => { sendStep('paywall_opened').catch(() => {}); };

const EMPTY = { installed: false, shortcut: false, none: false };

export function watchSetup(id = userId()) {
  if (!id) return { ...EMPTY };
  return { ...EMPTY, ...(disk.get(SETUP_KEY, {})[id] ?? {}) };
}

function saveSetup(id, patch) {
  const all = disk.get(SETUP_KEY, {});
  all[id] = { ...EMPTY, ...(all[id] ?? {}), ...patch };
  disk.set(SETUP_KEY, all);
}

export function markWatchStep(which) {
  const id = userId();
  if (!id) return;
  if (which === 'installed') { saveSetup(id, { installed: true }); sendStep('watch_installed'); }
  else if (which === 'shortcut') { saveSetup(id, { shortcut: true }); sendStep('watch_shortcut'); }
  else if (which === 'none') { saveSetup(id, { none: true }); sendStep('no_watch'); }
}

export function watchSetupState({ signedIn = false, setup = EMPTY, hasWatchNote = false } = {}) {
  const steps = [
    { key: 'installed', done: Boolean(setup.installed || hasWatchNote) },
    { key: 'shortcut', done: Boolean(setup.shortcut) },
    { key: 'note', done: Boolean(hasWatchNote) },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return { show: Boolean(signedIn) && !setup.none && doneCount < steps.length, steps, doneCount };
}

export function watchWords(platform) {
  const wear = {
    installed: 'On the watch, open the Play Store and install Mullo. Or on your phone, open Apps on your phone and add it.',
    shortcut: 'Touch and hold the watch face, tap Edit, pick a slot, and choose Mullo record. On a Galaxy Watch you can also use Settings, Advanced features, Double press, Mullo record.',
  };
  const apple = {
    installed: 'It comes with the iPhone app. On your iPhone open the Watch app, find Mullo and tap Install.',
    shortcut: 'Touch and hold the watch face, tap Edit, pick a slot, and choose Mullo record.',
  };
  if (platform === 'android-app') return wear;
  if (platform === 'ios-app') return apple;
  return {
    installed: 'Wear OS: install Mullo from the Play Store on the watch. Apple Watch: open the Watch app on your iPhone, find Mullo and tap Install.',
    shortcut: 'Touch and hold the watch face, tap Edit, pick a slot, and choose Mullo record. On a Galaxy Watch you can also use Double press in Settings, Advanced features.',
  };
}
