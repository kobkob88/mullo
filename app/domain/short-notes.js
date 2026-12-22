import { dropFillers } from '../core/fillers.js';

export const SHORT_NOTE_WORDS = 40;
export const SHORT_NOTE_MS = 20_000;
export const SHORT_NOTE_FAST_WORDS = 80;
export const OWN_WORDS_MAX = 1200;

const countWords = (text) => (String(text ?? '').match(/\S+/g) ?? []).length;

export function noteText(segments) {
  return (Array.isArray(segments) ? segments : [])
    .map((s) => String(s?.text ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ');
}

export function isShortNote(segments) {
  const words = countWords(noteText(segments));
  if (!words) return false;
  if (words <= SHORT_NOTE_WORDS) return true;
  const ends = (Array.isArray(segments) ? segments : []).map((s) => Number(s?.end_ms ?? s?.start_ms)).filter(Number.isFinite);
  const lastMs = ends.length ? Math.max(...ends) : 0;
  return lastMs > 0 && lastMs < SHORT_NOTE_MS && words <= SHORT_NOTE_FAST_WORDS;
}

export const ownWordsApplies = ({ ownWords = false, segments = [], write = null } = {}) =>
  ownWords === true && !write && isShortNote(segments);

export function ownWordsTemplate(t) {
  const blocks = Array.isArray(t?.blocks) ? t.blocks : [];
  const text = blocks.find((b) => b.kind !== 'actions') ?? { heading: 'Note', kind: 'overview' };
  const tasks = blocks.find((b) => b.kind === 'actions');
  const { style: _style, ...rest } = t ?? {};
  return { ...rest, blocks: [{ heading: text.heading, kind: text.kind }, ...(tasks ? [tasks] : [])] };
}

const clipTo = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

export const ownWordsBody = (segments) => clipTo(dropFillers(noteText(segments)), OWN_WORDS_MAX);

export function ownWordsTitle(segments) {
  const words = ownWordsBody(segments).split(/\s+/).filter(Boolean);
  const title = words.slice(0, 7).join(' ').replace(/[\s,;:.!?…]+$/u, '');
  return title ? clipTo(title, 64) : null;
}

export function ownWordsSummary(template, segments, actions = []) {
  const t = ownWordsTemplate(template);
  return {
    template: t.id,
    engine: 'local',
    blocks: t.blocks.map((b) => ({ heading: b.heading, items: b.kind === 'actions' ? actions.map((a) => a.label) : [ownWordsBody(segments)] })),
  };
}
