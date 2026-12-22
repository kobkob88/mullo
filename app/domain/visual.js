export const VISUAL_MIN_MS = 20 * 60_000;
export const MAX_BLOCKS = 6;
export const BLOCK_TYPES = ['items', 'bar', 'steps', 'people', 'numbers', 'open'];
const MAX_CARDS = 4;
const MAX_ROWS = 10;
const MAX_SEGMENTS = 5;
const MAX_STEPS = 8;
const MAX_PEOPLE = 6;
const MAX_JOBS = 4;
const MAX_NUMBERS = 6;
const MAX_OPEN = 6;
const MAX_QTY = 1e9;

function line(v, n) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  const s = String(v).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...s].slice(0, n).join('').trim();
}

export function clockMs(v, durationMs = null) {
  if (Number.isFinite(v) && v >= 0) return capAt(Math.round(v), durationMs);
  const m = /^(\d{1,3}):([0-5]\d)(?::([0-5]\d))?$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const ms = (m[3] === undefined ? Number(m[1]) * 60 + Number(m[2]) : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000;
  return capAt(ms, durationMs);
}
const capAt = (ms, durationMs) => (Number.isFinite(durationMs) && durationMs > 0 && ms > durationMs + 60_000 ? null : ms);

const qtyOf = (v) => {
  const n = typeof v === 'string' ? Number(v.replace(/,/g, '')) : v;
  return Number.isFinite(n) && n >= 0 && n <= MAX_QTY ? Math.round(n * 100) / 100 : null;
};
const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
export const sameName = (s) => String(s ?? '').toLowerCase().replace(/[\s.,'"’`״׳()\-_/]+/g, '');
export const oneUnit = (rows) => new Set((rows ?? []).map((r) => sameName(r.unit))).size <= 1;

function itemsBlock(b, at) {
  const cards = list(b.cards, MAX_CARDS).map((c) => {
    if (!c || typeof c !== 'object') return null;
    const seen = new Set();
    const rows = list(c.rows, MAX_ROWS).map((r) => {
      const label = line(r?.label, 40);
      const qty = qtyOf(r?.qty);
      const key = sameName(label);
      if (!label || qty === null || seen.has(key)) return null;
      seen.add(key);
      return { label, qty, unit: line(r?.unit, 20) || null };
    }).filter(Boolean);
    const title = line(c.title, 60);
    if (!title || !rows.length) return null;
    return { title, sub: line(c.sub, 100) || null, at_ms: at(c.at ?? c.at_ms), rows, total: line(c.total, 80) || null };
  }).filter(Boolean);
  return cards.length ? { cards } : null;
}

function barBlock(b) {
  const segments = list(b.segments, MAX_SEGMENTS).map((s) => {
    const label = line(s?.label, 60);
    const pct = Number(s?.pct);
    return label && Number.isFinite(pct) && pct > 0 && pct <= 100 ? { label, pct: Math.round(pct) } : null;
  }).filter(Boolean);
  if (!segments.length || segments.reduce((n, s) => n + s.pct, 0) > 100) return null;
  return { segments, text: line(b.text, 240) || null };
}

function stepsBlock(b) {
  const steps = list(b.steps, MAX_STEPS).map((s) => {
    const label = line(s?.label, 60);
    return label ? { label, detail: line(s?.detail, 60) || null } : null;
  }).filter(Boolean);
  return steps.length >= 2 ? { steps, note: line(b.note, 200) || null } : null;
}

function peopleBlock(b) {
  const people = list(b.people, MAX_PEOPLE).map((p) => {
    const name = line(p?.name, 40);
    const jobs = list(p?.jobs, MAX_JOBS).map((j) => line(j, 120)).filter(Boolean);
    return name && jobs.length ? { name, jobs } : null;
  }).filter(Boolean);
  return people.length ? { people } : null;
}

function numbersBlock(b) {
  const items = list(b.items, MAX_NUMBERS).map((n) => {
    const value = line(n?.value, 16);
    const label = line(n?.label, 80);
    return value && label ? { value, label } : null;
  }).filter(Boolean);
  return items.length ? { items } : null;
}

function openBlock(b, at) {
  const items = list(b.items, MAX_OPEN).map((o) => {
    const text = line(o?.text, 160);
    return text ? { text, at_ms: at(o?.at ?? o?.at_ms) } : null;
  }).filter(Boolean);
  return items.length ? { items } : null;
}

const SHAPES = { items: itemsBlock, bar: barBlock, steps: stepsBlock, people: peopleBlock, numbers: numbersBlock, open: openBlock };

export function cleanVisual(raw, { durationMs = null } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const at = (v) => clockMs(v, durationMs);
  const blocks = [];
  for (const b of Array.isArray(raw.blocks) ? raw.blocks : []) {
    if (blocks.length >= MAX_BLOCKS) break;
    if (!b || typeof b !== 'object') continue;
    const type = b.type === 'shipments' ? 'items' : b.type;
    if (!Object.hasOwn(SHAPES, type)) continue;
    const title = line(b.title, 80);
    if (!title) continue;
    const shape = SHAPES[type](b, at);
    if (!shape) continue;
    blocks.push({ type, title, ...(type === 'people' ? {} : { at_ms: at(b.at ?? b.at_ms) }), ...shape });
  }
  if (!blocks.length) return null;
  return { headline: line(raw.headline, 200) || null, blocks };
}

export function noteLengthMs(rec, segments = []) {
  const own = Number(rec?.duration_ms) || 0;
  const said = Math.max(0, ...(segments ?? []).map((s) => Number(s?.end_ms ?? s?.start_ms) || 0));
  return Math.max(own, said);
}

export function visualTabShown(rec, { tester = false } = {}) {
  if (!tester || !rec || rec.transcript_only) return false;
  if (cleanVisual(rec.visual)) return true;
  return Boolean(rec.summary?.blocks?.length) && noteLengthMs(rec) >= VISUAL_MIN_MS;
}

export function visualDueAfterSummary(rec, segments, { tester = false } = {}) {
  if (!tester || !rec || rec.transcript_only || !rec.summary?.blocks?.length) return false;
  if (rec.visual || rec.visual_state?.tried) return false;
  return noteLengthMs(rec, segments) >= VISUAL_MIN_MS;
}

export function visualPayload(rec, segments, { vocabulary = [], tasks = [] } = {}) {
  const named = (label) => (label && typeof rec?.speakers?.[label] === 'string' && rec.speakers[label].trim() ? rec.speakers[label].trim() : null);
  return {
    title: line(rec?.title, 200),
    duration_ms: noteLengthMs(rec, segments),
    summary: (rec?.summary?.blocks ?? []).map((b) => ({ heading: line(b?.heading, 120), items: (b?.items ?? []).map((i) => line(i, 400)).filter(Boolean) })),
    ...(tasks.length ? { tasks: tasks.map((t) => line(t, 300)).filter(Boolean).slice(0, 60) } : {}),
    segments: (segments ?? []).map((s) => ({
      start_ms: Number.isFinite(s?.start_ms) ? s.start_ms : null, speaker: named(s?.speaker) ?? s?.speaker ?? null, text: String(s?.text ?? ''),
    })).filter((s) => s.text.trim()),
    named: [...new Set((segments ?? []).map((s) => named(s?.speaker)).filter(Boolean))].slice(0, 20),
    ...(Array.isArray(vocabulary) && vocabulary.length ? { vocabulary: vocabulary.slice(0, 60) } : {}),
  };
}

const digitsIn = (s) => (String(s ?? '').match(/\d[\d,.]*/g) ?? []).map((d) => d.replace(/[,.](?=\d{3}\b)/g, '').replace(/[.,]$/, ''));
const numKey = (d) => String(Number(String(d).replace(/,/g, '')));
export const NUMBER_WORDS = {
  half: 0.5, '½': 0.5, quarter: 0.25, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12, twenty: 20, hundred: 100,
  חצי: 0.5, רבע: 0.25, אחד: 1, אחת: 1, שניים: 2, שתיים: 2, שני: 2, שתי: 2, שלוש: 3, שלושה: 3, ארבע: 4, ארבעה: 4, חמש: 5, חמישה: 5,
  שש: 6, שישה: 6, שבע: 7, שבעה: 7, שמונה: 8, תשע: 9, תשעה: 9, עשר: 10, עשרה: 10, תריסר: 12, עשרים: 20, מאה: 100,
};
const wordsIn = (s) => (String(s ?? '').toLowerCase().match(/[\p{L}½]+/gu) ?? []).flatMap((w) => {
  const n = NUMBER_WORDS[w] ?? (/^[והבלשמכ]/.test(w) ? NUMBER_WORDS[w.slice(1)] : undefined);
  return n === undefined ? [] : [String(n)];
});
export const SPEAKER_LABEL = /(speaker|דובר(ת)?)[\s_#-]*\d+/iu;
const plain = (s) => String(s ?? '').toLowerCase().replace(/["״'׳]/g, '');
function named(name, text) {
  const n = plain(name).trim();
  if (n.length < 2) return false;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}])[והבלשמכ]?${esc}($|[^\\p{L}])`, 'u').test(plain(text));
}

export function fromSummary(visual, notes = [], { speakers = [] } = {}) {
  if (!visual?.blocks) return visual;
  const text = notes.join('\n');
  const nums = new Set([...digitsIn(text).flatMap((d) => [d, numKey(d)]), ...wordsIn(text)]);
  let dropped = 0;
  const keep = (ok) => { if (!ok) dropped += 1; return ok; };
  const inSummary = (value) => {
    const ds = digitsIn(value);
    if (!ds.length) return true;
    if (ds.length === 1 && numKey(ds[0]) === '1') return true;
    return ds.every((d) => nums.has(d) || nums.has(numKey(d)));
  };
  const label = (s) => SPEAKER_LABEL.test(String(s ?? ''));
  const clean = (s) => (label(s) ? null : s);
  const isPerson = (name) => !label(name) && (speakers.some((sp) => plain(sp).trim() === plain(name).trim()) || named(name, text));
  const blocks = visual.blocks.map((b0) => {
    if (label(b0.title)) return keep(false);
    const b = { ...b0 };
    if (b.type === 'items') {
      b.cards = b.cards.filter((c) => keep(!label(c.title))).map((c) => ({
        ...c, sub: clean(c.sub), total: clean(c.total) && inSummary(c.total) ? c.total : null,
        rows: c.rows.filter((r) => keep(!label(r.label) && inSummary(String(r.qty)))),
      })).filter((c) => c.rows.length);
      return b.cards.length ? b : null;
    }
    if (b.type === 'numbers') {
      b.items = b.items.filter((n) => keep(!label(n.label) && !label(n.value) && inSummary(n.value)));
      return b.items.length ? b : null;
    }
    if (b.type === 'bar') {
      b.segments = b.segments.filter((s) => keep(!label(s.label) && inSummary(String(s.pct))));
      b.text = clean(b.text) && inSummary(b.text) ? b.text : null;
      return b.segments.length ? b : null;
    }
    if (b.type === 'steps') {
      b.steps = b.steps.filter((s) => keep(!label(s.label))).map((s) => ({ ...s, detail: s.detail && !label(s.detail) && inSummary(s.detail) ? s.detail : null }));
      b.note = clean(b.note) && inSummary(b.note) ? b.note : null;
      return b.steps.length >= 2 ? b : null;
    }
    if (b.type === 'people') {
      b.people = b.people.filter((p) => keep(isPerson(p.name)))
        .map((p) => {
          const kept = p.jobs.map((j, i) => [j, i]).filter(([j]) => keep(!label(j) && inSummary(j)));
          return { ...p, jobs: kept.map(([j]) => j), ...(p._j ? { _j: Object.fromEntries(kept.map(([, i], k) => [k, p._j[i]])) } : {}) };
        }).filter((p) => p.jobs.length);
      return b.people.length ? b : null;
    }
    if (b.type === 'open') {
      b.items = b.items.filter((o) => keep(!label(o.text) && inSummary(o.text)));
      return b.items.length ? b : null;
    }
    return b;
  }).filter(Boolean);
  if (!blocks.length) return null;
  return { ...visual, headline: visual.headline && !label(visual.headline) && inSummary(visual.headline) ? visual.headline : null, blocks, dropped };
}

export function visualSource(rec, tasks = []) {
  const s = JSON.stringify([rec?.summary?.blocks ?? [], [...tasks].map(String).sort(), rec?.speakers ?? {}]);
  let h1 = 0x811c9dc5;
  let h2 = 0;
  for (let i = 0; i < s.length; i += 1) {
    h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619) >>> 0;
    h2 = (Math.imul(h2, 31) + s.charCodeAt(i)) >>> 0;
  }
  return `${h1.toString(36)}${h2.toString(36)}`;
}
export const visualStale = (rec, tasks = []) => Boolean(rec?.visual?.source) && rec.visual.source !== visualSource(rec, tasks);

export const widthClass = (pct) => `vis-w-${Math.max(0, Math.min(100, Math.round((Number(pct) || 0) / 5) * 5))}`;
