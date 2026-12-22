import { disk } from './disk.js';
import { on, emit } from './bus.js';
import { account, mulloAccount } from './account.js';
import { getSettings, updateSettings, settingDefault } from './settings.js';
import { knownPlan } from './ai-plan.js';
import { remindersOnPhone } from './native.js';
import { mergeDoc, sameDoc, reconcile, flatOf, cleanDoc } from './memory-doc.js';

const syncOn = () => {
  const plan = knownPlan(mulloAccount().user()?.id);
  return Boolean(plan?.teach || plan?.effects);
};

const BASE = 'echo:memory:base';
const READ = 'echo:memory:read';
const MISSING = 'echo:memory:missing';
const READ_EVERY_MS = 50_000;
const MISSING_AGAIN_MS = 6 * 60 * 60_000;
const WRITE_TRIES = 3;

export const SWITCHES = {
  autoClose: ['effectsAutoClose', 'auto_close'], learnAuto: ['effectsLearnAuto', 'learn_auto'], notesOn: ['effectsOn', 'effects_on'],
  memoryKeep: ['memoryKeep', 'memory_keep'], claudeReads: ['memoryClaude', 'claude_reads'],
};
const DOC_KEY = 'memory_doc';
const KEYS = Object.keys(SWITCHES);
const bool = (v) => (typeof v === 'boolean' ? v : null);
const lists = (s) => ({ memory: [...(s?.memory ?? [])], vocabulary: [...(s?.vocabulary ?? [])], learn: s?.learn !== false });
const fields = (s) => ({ ...lists(s), doc: s?.memoryDoc ?? null, ...Object.fromEntries(KEYS.map((k) => [k, s?.[SWITCHES[k][0]] === true])) });
const baseOf = (b) => ({ ...lists(b), doc: b?.doc ?? null, ...Object.fromEntries(KEYS.map((k) => [k, bool(b?.[k])])) });
const fieldsThere = (row) => ({
  ...lists({ memory: Array.isArray(row.memory) ? row.memory : [], vocabulary: Array.isArray(row.vocabulary) ? row.vocabulary : [], learn: row.learn }),
  doc: row.extra?.[DOC_KEY] && typeof row.extra[DOC_KEY] === 'object' ? row.extra[DOC_KEY] : null,
  ...Object.fromEntries(KEYS.map((k) => [k, bool(row.extra?.[SWITCHES[k][1]])])),
});
export const PREFS = [
  'listen', 'transcript', 'template', 'templates', 'shortNotesOwnWords', 'shortNotesOwnWordsSet', 'effectsAnswers', 'autoDrafts',
  'reminders', 'remindersHidden', 'morningOn', 'morningAt', 'eveningOn', 'eveningAt', 'afternoonOn', 'afternoonAt',
];
export const PREF_SETS = { wrapupHidden: 'map', mulloAiDismissed: 'list' };
const PREFS_KEY = 'settings';
const ALL_PREFS = [...PREFS, ...Object.keys(PREF_SETS)];
const prefsOn = () => {
  try { return syncOn(); } catch { return false; }
};
const has = (o, k) => Boolean(o) && Object.prototype.hasOwnProperty.call(o, k);
const canon = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const eq = (a, b) => canon(a) === canon(b);
const prefsOf = (s) => Object.fromEntries(ALL_PREFS.map((k) => [k, s?.[k]]));
const empty = (v) => v == null || (Array.isArray(v) ? !v.length : typeof v === 'object' && !Object.keys(v).length);

function mergeList(base, here = [], there = []) {
  const was = base ? new Set(base) : null;
  const goneHere = new Set(was ? [...was].filter((x) => !here.includes(x)) : []);
  const goneThere = new Set(was ? [...was].filter((x) => !there.includes(x)) : []);
  const out = [...there.filter((x) => !goneHere.has(x)), ...here.filter((x) => !there.includes(x) && !goneThere.has(x))];
  return out.filter((x, i) => out.indexOf(x) === i);
}
function mergeMap(base, here = {}, there = {}, today = '') {
  const out = {};
  for (const k of new Set([...Object.keys(there), ...Object.keys(here)])) {
    const h = here[k];
    const t = there[k];
    const b = base ? base[k] : undefined;
    const v = h === t ? h : !base ? h ?? t : h === b ? t : t === b ? h : h ?? t;
    if (v !== undefined && (v === '*' || v > today)) out[k] = v;
  }
  return out;
}

export const RINGS = ['reminders', 'remindersHidden', 'morningOn', 'morningAt', 'eveningOn', 'eveningAt', 'afternoonOn', 'afternoonAt'];
export function mergePrefs(base, here, there, { today = '', defaultOf = settingDefault, rings = true, chosen = () => true } = {}) {
  const values = {};
  const up = [];
  for (const k of PREFS) {
    const inBase = has(base, k);
    const inThere = has(there, k);
    if (!rings && RINGS.includes(k)) {
      values[k] = inThere ? there[k] : here[k];
      if (inThere) up.push(k);
    } else if (inBase && !eq(here[k], base[k])) { values[k] = here[k]; up.push(k); } else if (inThere) { values[k] = there[k]; up.push(k); } else {
      values[k] = here[k];
      if (inBase || (chosen(k) && !eq(here[k], defaultOf(k)))) up.push(k);
    }
  }
  for (const [k, kind] of Object.entries(PREF_SETS)) {
    const b = has(base, k) ? base[k] : null;
    const t = has(there, k) ? there[k] : undefined;
    values[k] = kind === 'map' ? mergeMap(b, here[k] ?? {}, t ?? {}, today) : mergeList(b, here[k] ?? [], t ?? []);
    if (has(base, k) || has(there, k) || !empty(values[k])) up.push(k);
  }
  return { values, up };
}
const prefsChanged = (base, here, rings = remindersOnPhone(), chosen = () => true) => ALL_PREFS.filter((k) => rings || !RINGS.includes(k)).some((k) => (has(base, k) ? !eq(here[k], base[k]) : chosen(k) && !empty(here[k]) && !eq(here[k], settingDefault(k))));
export const chosenIn = (s) => (k) => k !== 'shortNotesOwnWords' || s?.shortNotesOwnWordsSet === true;
const thereOfRow = (row) => (row?.extra?.[PREFS_KEY] && typeof row.extra[PREFS_KEY] === 'object' && !Array.isArray(row.extra[PREFS_KEY]) ? row.extra[PREFS_KEY] : null);
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const low = (s) => String(s).toLocaleLowerCase();
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const same = (a, b) => sameList(a.memory, b.memory) && sameList(a.vocabulary, b.vocabulary) && a.learn === b.learn
  && (a.doc === undefined || b.doc === undefined || sameDoc(a.doc, b.doc))
  && KEYS.every((k) => (a[k] ?? null) === (b[k] ?? null));

export function mergeLines(base, here, there) {
  const was = base ? new Set(base.map(low)) : null;
  const now = new Set(here.map(low));
  const removed = was ? new Set([...was].filter((x) => !now.has(x))) : new Set();
  const added = was ? here.filter((x) => !was.has(low(x))) : here;
  const out = [];
  const seen = new Set();
  for (const x of [...there.filter((t) => !removed.has(low(t))), ...added]) {
    if (!seen.has(low(x))) { seen.add(low(x)); out.push(x); }
  }
  return out;
}

export function mergeMemory(base, here, there) {
  const changedHere = (k) => base && base[k] != null && here[k] !== base[k];
  const firstHere = (k) => base?.[k] == null;
  const firstOf = (k, there_) => (k === 'notesOn' && there_ != null ? here[k] && there_ : there_);
  const switches = (fromThere) => Object.fromEntries(KEYS.filter((k) => k in here || (there && k in there))
    .map((k) => [k, changedHere(k) ? here[k] : firstHere(k) ? (firstOf(k, fromThere(k)) ?? here[k]) : (fromThere(k) ?? false)]));
  if (!there) return { ...here, ...switches(() => null) };
  const memory = mergeLines(base?.memory, here.memory, there.memory);
  const doc = 'doc' in here ? reconcile(mergeDoc(base?.doc ?? null, here.doc, there.doc), memory, { by: 'mullo', at: new Date().toISOString() }).doc : undefined;
  return {
    ...(doc ? { doc, memory: flatOf(doc) } : { memory }),
    vocabulary: mergeLines(base?.vocabulary, here.vocabulary, there.vocabulary),
    learn: base && here.learn !== base.learn ? here.learn : there.learn,
    ...switches((k) => there[k]),
  };
}

const noTable = (res, body) => res.status === 404 || ['PGRST205', '42P01'].includes(body?.code);
const failed = (body, status) => new Error(body?.message ?? `Mullo Memory didn't sync (${status})`);

let running = null;
export function syncMemory({ force = false } = {}) {
  if (!running) running = once(force).finally(() => { running = null; });
  return running;
}

async function once(force) {
  const userId = account().user()?.id;
  if (!userId || !syncOn()) return 'off';
  if (Date.now() - disk.get(MISSING, 0) < MISSING_AGAIN_MS) return 'missing';
  const kept = disk.get(BASE, null);
  const base = kept?.userId === userId ? baseOf(kept) : null;
  const withPrefs = prefsOn();
  const basePrefs = kept?.userId === userId && kept.prefs && typeof kept.prefs === 'object' ? kept.prefs : null;
  const first = fields(getSettings());
  const prefsWait = withPrefs && prefsChanged(basePrefs, prefsOf(getSettings()), remindersOnPhone(), chosenIn(getSettings()));
  if (!force && base && same(base, first) && !prefsWait && Date.now() - disk.get(READ, 0) < READ_EVERY_MS) return 'later';

  for (let tries = 1; ; tries += 1) {
    const res = await account().request(`rest/v1/preferences?select=memory,vocabulary,learn,extra,updated_at&owner_id=eq.${encodeURIComponent(userId)}`);
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      if (noTable(res, body)) { disk.set(MISSING, Date.now()); return 'missing'; }
      throw failed(body, res.status);
    }
    disk.remove(MISSING);
    disk.set(READ, Date.now());
    const row = Array.isArray(body) ? body[0] : null;
    const there = row ? fieldsThere(row) : null;

    const now = getSettings();
    const here = fields(now);
    const merged = mergeMemory(base, here, there);
    const prefs = withPrefs ? mergePrefs(basePrefs, prefsOf(now), thereOfRow(row), { today: localToday(), rings: remindersOnPhone(), chosen: chosenIn(now) }) : null;
    const prefsMoved = Boolean(prefs) && !eq(prefs.values, prefsOf(now));
    const memoryMoved = !same(merged, here);
    const after = memoryMoved || prefsMoved
      ? applying(() => updateSettings({ ...(memoryMoved ? settingsOf(merged) : {}), ...(prefsMoved ? prefs.values : {}) }))
      : now;
    const agreed = memoryMoved ? fields(after) : here;
    const up = prefs ? pick(prefsOf(after), prefs.up) : null;
    const prefsDiffer = Boolean(prefs) && !eq(up, thereOfRow(row) ?? {});
    if (prefsMoved) emit('settings-pulled', after);
    if (!there || !same(agreed, there) || prefsDiffer) {
      const wrote = await write(userId, row, agreed, up);
      if (wrote === 'missing') return 'missing';
      if (!wrote) {
        if (tries >= WRITE_TRIES) throw new Error('Mullo Memory changed meanwhile - it syncs again soon');
        continue;
      }
    }
    const keptPrefs = up ?? basePrefs;
    disk.set(BASE, { userId, ...agreed, ...(keptPrefs ? { prefs: keptPrefs } : {}) });
    return same(agreed, first) && there && same(agreed, there) && !prefsMoved && !prefsDiffer ? 'same' : 'synced';
  }
}

const settingsOf = (m) => ({
  memory: m.memory, vocabulary: m.vocabulary, learn: m.learn, ...(m.doc ? { memoryDoc: m.doc } : {}),
  ...Object.fromEntries(KEYS.filter((k) => typeof m[k] === 'boolean').map((k) => [SWITCHES[k][0], m[k]])),
});

async function write(userId, row, agreed, prefs = null) {
  const extra = { ...(row?.extra && typeof row.extra === 'object' ? row.extra : {}),
    ...Object.fromEntries(KEYS.map((k) => [SWITCHES[k][1], agreed[k] === true])),
    ...(agreed.doc ? { [DOC_KEY]: cleanDoc(agreed.doc) } : {}),
    ...(prefs ? { [PREFS_KEY]: prefs } : {}) };
  const body = JSON.stringify({ memory: agreed.memory, vocabulary: agreed.vocabulary, learn: agreed.learn, extra });
  const put = row
    ? await account().request(`rest/v1/preferences?owner_id=eq.${encodeURIComponent(userId)}&updated_at=eq.${encodeURIComponent(String(row.updated_at ?? ''))}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' }, body,
    })
    : await account().request('rest/v1/preferences?on_conflict=owner_id', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=representation' }, body,
    });
  const got = await put.json().catch(() => null);
  if (!put.ok) {
    if (noTable(put, got)) { disk.set(MISSING, Date.now()); return 'missing'; }
    throw failed(got, put.status);
  }
  return Array.isArray(got) && got.length > 0;
}

let quiet = false;
function applying(fn) {
  quiet = true;
  try { return fn(); } finally { quiet = false; }
}

export function watchMemory(soon) {
  let last = fields(getSettings());
  let lastPrefs = prefsOf(getSettings());
  return on('settings', (s) => {
    const now = fields(s);
    const nowPrefs = prefsOf(s);
    const changed = !same(now, last) || (!eq(nowPrefs, lastPrefs) && prefsOn());
    last = now;
    lastPrefs = nowPrefs;
    if (changed && !quiet) soon();
  });
}

export function forgetMemorySync() {
  for (const k of [BASE, READ, MISSING]) disk.remove(k);
}
