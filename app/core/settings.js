import { disk } from './disk.js';
import { emit } from './bus.js';
import { baseCode, isKnownLanguage, DEFAULT_LANGUAGE, AUTO } from './languages.js';
import { MAX_MEMORY, MEMORY_CHARS, parseMemory } from './memory-lines.js';
import { cleanDoc, docFromMemory, reconcile, flatOf, applyEdit, undoChange, docForAI, withVersion } from './memory-doc.js';

const KEY = 'echo:settings';
const LEGACY_KEY = 'echo:record-prefs';
export const SAME = 'same';
export const MAX_VOCABULARY = 60;
export { MAX_MEMORY, MEMORY_CHARS, parseMemory };

export const APPEARANCES = ['system', 'dark', 'light'];
export const KEEP_AUDIO = ['keep', 'notes', '7', '30'];
export const SERVER_KEEP = ['collected', '1h', '6h', '24h'];

const DEFAULTS = {
  listen: DEFAULT_LANGUAGE, transcript: SAME, template: 'voice_note', vocabulary: [],
  livePreview: true, appearance: 'system', templates: [], reminders: true, remindersHidden: false, morningOn: false, morningAt: '09:00',
  autoDrafts: true, keepAudio: 'keep', serverKeep: '24h', transcriptOnly: false, pushReady: true, pushTitle: false, shortNotesOwnWords: true, shortNotesOwnWordsSet: false,
  memory: [], memoryDoc: null, memoryKeep: true, memoryClaude: false, learn: true, effectsSince: null, effectsOn: true, effectsAutoClose: false, effectsLearnAuto: false, effectsAnswers: true,
  mulloAiDismissed: [], eveningOn: true, eveningAt: '19:00', wrapupHidden: {}, afternoonOn: true, afternoonAt: '15:00',
};
const ownWordsOf = (raw) => raw.shortNotesOwnWords !== false || raw.shortNotesOwnWordsSet !== true;

export const settingDefault = (key) => structuredClone(DEFAULTS[key]);

const HIDDEN_KEY = /^[a-z]:[\w:-]{1,200}$/;
function hiddenOf(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const ok = Object.entries(raw).filter(([k, v]) => HIDDEN_KEY.test(k) && (v === '*' || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v))));
  return Object.fromEntries(ok.slice(-500));
}

export function parseVocabulary(text) {
  const seen = new Set();
  const out = [];
  for (const raw of String(text ?? '').split(/[\n,;]+/)) {
    const v = raw.trim().replace(/\s+/g, ' ').slice(0, 60);
    const key = v.toLocaleLowerCase();
    if (!v || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
    if (out.length >= MAX_VOCABULARY) break;
  }
  return out;
}

export function normalizeSettings(raw = {}) {
  const listen = baseCode(raw.listen ?? raw.lang) ?? DEFAULT_LANGUAGE;
  const transcript = raw.transcript === SAME || !raw.transcript ? SAME : (baseCode(raw.transcript) ?? SAME);
  return {
    listen: isKnownLanguage(listen) ? listen : DEFAULT_LANGUAGE,
    transcript: transcript === AUTO ? SAME : transcript,
    template: typeof raw.template === 'string' ? raw.template : DEFAULTS.template,
    vocabulary: Array.isArray(raw.vocabulary) ? parseVocabulary(raw.vocabulary.join('\n')) : [],
    livePreview: raw.livePreview !== false,
    appearance: APPEARANCES.includes(raw.appearance) ? raw.appearance : 'system',
    reminders: raw.reminders !== false,
    remindersHidden: raw.remindersHidden === true,
    morningOn: raw.morningOn === true,
    morningAt: typeof raw.morningAt === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.morningAt) ? raw.morningAt : '09:00',
    autoDrafts: raw.autoDrafts !== false,
    keepAudio: KEEP_AUDIO.includes(raw.keepAudio) ? raw.keepAudio : 'keep',
    serverKeep: SERVER_KEEP.includes(raw.serverKeep) ? raw.serverKeep : '24h',
    transcriptOnly: raw.transcriptOnly === true,
    pushReady: raw.pushReady !== false,
    pushTitle: raw.pushTitle === true,
    shortNotesOwnWords: ownWordsOf(raw),
    shortNotesOwnWordsSet: raw.shortNotesOwnWordsSet === true,
    ...memoryOf(raw),
    memoryKeep: raw.memoryKeep !== false,
    memoryClaude: raw.memoryClaude === true,
    learn: raw.learn !== false,
    effectsSince: typeof raw.effectsSince === 'string' ? raw.effectsSince : null,
    effectsAutoClose: raw.effectsAutoClose === true,
    effectsLearnAuto: raw.effectsLearnAuto === true,
    effectsOn: raw.effectsOn !== false,
    effectsAnswers: raw.effectsAnswers !== false,
    eveningOn: raw.eveningOn !== false,
    eveningAt: typeof raw.eveningAt === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.eveningAt) ? raw.eveningAt : '19:00',
    wrapupHidden: hiddenOf(raw.wrapupHidden),
    afternoonOn: raw.afternoonOn !== false,
    afternoonAt: typeof raw.afternoonAt === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.afternoonAt) ? raw.afternoonAt : '15:00',
    mulloAiDismissed: Array.isArray(raw.mulloAiDismissed) ? raw.mulloAiDismissed.filter((k, i, all) => typeof k === 'string' && all.lastIndexOf(k) === i).slice(-200) : [],
    templates: Array.isArray(raw.templates) ? raw.templates.filter((t) => t && typeof t === 'object').slice(0, 10) : [],
  };
}

function memoryOf(raw) {
  const memory = Array.isArray(raw.memory) ? parseMemory(raw.memory.filter((m) => typeof m === 'string').join('\n')) : [];
  const doc = raw.memoryDoc && typeof raw.memoryDoc === 'object'
    ? reconcile(cleanDoc(raw.memoryDoc), memory, { by: 'you', at: new Date().toISOString() }).doc
    : docFromMemory(memory, { at: null });
  return { memoryDoc: doc, memory: flatOf(doc) };
}

export function getSettings() {
  let saved = disk.get(KEY, null);
  if (!saved) {
    const legacy = disk.get(LEGACY_KEY, {});
    saved = { ...(legacy.lang ? { listen: legacy.lang } : {}), ...(legacy.template ? { template: legacy.template } : {}) };
  }
  const s = normalizeSettings({ ...DEFAULTS, ...saved });
  if (!saved.memoryDoc && s.memory.length) disk.set(KEY, s);
  return s;
}

export function updateSettings(patch) {
  const before = getSettings();
  const full = patch && 'memoryDoc' in patch && !('memory' in patch) ? { ...patch, memory: flatOf(cleanDoc(patch.memoryDoc)) } : patch;
  const next = normalizeSettings({ ...before, ...full });
  disk.set(KEY, next);
  if (JSON.stringify(before.memoryDoc.lines) !== JSON.stringify(next.memoryDoc.lines)) keepVersion(before.memoryDoc);
  emit('settings', next);
  return next;
}

export function addVocabulary(entry) {
  const { vocabulary } = getSettings();
  const clean = String(entry ?? '').trim().replace(/\s+/g, ' ');
  if (vocabulary.some((v) => v.toLocaleLowerCase() === clean.toLocaleLowerCase())) return 'already';
  if (vocabulary.length >= MAX_VOCABULARY) return 'full';
  updateSettings({ vocabulary: [...vocabulary, clean] });
  return 'added';
}

const VERSIONS = 'echo:memory:versions';
function keepVersion(doc) {
  disk.set(VERSIONS, withVersion(disk.get(VERSIONS, []), doc, new Date().toISOString()));
}
export const memoryVersions = () => disk.get(VERSIONS, []);
export const forgetMemoryVersions = () => disk.remove(VERSIONS);

export function editMemory(edit, who = {}) {
  const s = getSettings();
  const out = applyEdit(s.memoryDoc, edit, { at: new Date().toISOString(), vocabulary: s.vocabulary, ...who });
  if (out.change) updateSettings({ memoryDoc: out.doc });
  return out;
}

export function undoMemoryChange(changeId) {
  const out = undoChange(getSettings().memoryDoc, changeId, { at: new Date().toISOString() });
  if (out.result === 'undone') updateSettings({ memoryDoc: out.doc });
  return out.result;
}

export function addMemory(line, { by = 'teach', section = null, from_note = null } = {}) {
  const r = editMemory({ op: 'add', text: line, ...(section ? { section } : {}) }, { by, from_note, mayTouchYours: true }).result;
  return r === 'added' ? 'added' : r === 'full' ? 'full' : 'already';
}

export function removeMemory(line) {
  const key = String(line ?? '').trim().toLocaleLowerCase();
  const found = getSettings().memoryDoc.lines.find((l) => l.text.toLocaleLowerCase() === key);
  if (!found) return 'gone';
  return editMemory({ op: 'remove', line: found.id }, { by: 'you' }).result === 'removed' ? 'removed' : 'gone';
}

export const memoryToSend = (s = getSettings()) => (s.learn ? docForAI(s.memoryDoc) : []);

export function transcriptTarget(settings, listen) {
  return settings.transcript === SAME ? null : (settings.transcript === baseCode(listen) ? null : settings.transcript);
}
