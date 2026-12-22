import { sameName } from './visual.js';

const MAX_OVERRIDES = 120;
const one = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

export const FIELDS = {
  headline: { headline: 200 },
  block: { title: 80 }, card: { title: 60, sub: 100, total: 80 }, row: { label: 40, qty: 'number', unit: 20 },
  segment: { label: 60, pct: 'pct' }, bartext: { text: 240 }, step: { label: 60, detail: 60 }, note: { note: 200 },
  person: { name: 40 }, job: { text: 120 }, tile: { value: 16, label: 80 }, open: { text: 160 },
};

export function elementsOf(visual) {
  const out = [];
  const add = (kind, key, obj, map = (f) => f) => out.push({ kind, key, obj, map });
  if (!visual?.blocks) return out;
  add('headline', 'headline', visual);
  for (const b of visual.blocks) {
    const bk = `${b.type}:${sameName(b.title)}`;
    add('block', `b|${bk}`, b);
    if (b.type === 'items') {
      for (const c of b.cards) {
        const ck = `${bk}|${sameName(c.title)}`;
        add('card', `c|${ck}`, c);
        for (const r of c.rows) add('row', `r|${ck}|${sameName(r.label)}`, r);
      }
    } else if (b.type === 'bar') {
      for (const s of b.segments) add('segment', `g|${bk}|${sameName(s.label)}`, s);
      if (b.text) add('bartext', `t|${bk}`, b);
    } else if (b.type === 'steps') {
      for (const s of b.steps) add('step', `s|${bk}|${sameName(s.label)}`, s);
      if (b.note) add('note', `n|${bk}`, b);
    } else if (b.type === 'people') {
      for (const p of b.people) {
        add('person', `p|${bk}|${sameName(p.name)}`, p);
        p.jobs.forEach((j, i) => out.push({ kind: 'job', key: `j|${bk}|${sameName(p.name)}|${sameName(j)}`, obj: p, index: i }));
      }
    } else if (b.type === 'numbers') {
      for (const n of b.items) add('tile', `v|${bk}|${sameName(n.label)}`, n);
    } else if (b.type === 'open') {
      for (const o of b.items) add('open', `o|${bk}|${sameName(o.text)}`, o);
    }
  }
  return out;
}

export function cleanField(kind, field, value) {
  const rule = FIELDS[kind]?.[field];
  if (!rule) return null;
  if (rule === 'number' || rule === 'pct') {
    const n = Number(String(value ?? '').replace(/[,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0 || n > (rule === 'pct' ? 100 : 1e9)) return null;
    return Math.round(n * 100) / 100;
  }
  const s = one(value, rule);
  return s || null;
}

export function withOverrides(visual, overrides = []) {
  if (!visual?.blocks) return visual;
  const copy = structuredClone(visual);
  const els = elementsOf(copy);
  for (const el of els) {
    if (el.kind === 'job') { el.obj._j = { ...(el.obj._j ?? {}), [el.index]: el.key }; continue; }
    if (el.kind === 'bartext' || el.kind === 'note') continue;
    el.obj._k = el.key;
  }
  for (const o of Array.isArray(overrides) ? overrides.slice(-MAX_OVERRIDES) : []) {
    const el = els.find((e) => e.key === o?.key);
    if (!el) continue;
    const kind = el.kind;
    const value = cleanField(kind, o.field, o.value);
    if (value === null) continue;
    if (kind === 'job') el.obj.jobs[el.index] = value;
    else el.obj[o.field] = value;
  }
  return copy;
}

export function addOverride(visual, overrides, { key, field, value }) {
  const el = elementsOf(visual).find((e) => e.key === key);
  if (!el) return null;
  const clean = cleanField(el.kind, field, value);
  if (clean === null) return null;
  const rest = (Array.isArray(overrides) ? overrides : []).filter((o) => !(o.key === key && o.field === field));
  return [...rest, { key, field, value: clean }].slice(-MAX_OVERRIDES);
}

export function basisOf(rec, tasks = []) {
  return [...(rec?.summary?.blocks ?? []).flatMap((b) => [b?.heading, ...(b?.items ?? [])]), ...tasks].map((l) => one(l, 400)).filter(Boolean);
}

const numbersIn = (s) => (String(s ?? '').match(/\d[\d,.]*/g) ?? []).map((d) => Number(d.replace(/[,.](?=\d{3}\b)/g, '').replace(/[.,]$/, ''))).filter(Number.isFinite);
const STOP = new Set(['של', 'עם', 'את', 'על', 'and', 'the', 'of', 'for', 'to', 'in', 'a', 'יחידות', 'units', 'unit']);
const wordsOf = (s) => new Set((String(s ?? '').toLowerCase().match(/[\p{L}"״'׳]+/gu) ?? [])
  .map((w) => w.replace(/["״'׳]/g, '')).filter((w) => w.length >= 2 && !STOP.has(w)));
const bare = (w) => (/^[והבלשמכ][א-ת]{2,}$/.test(w) ? w.slice(1) : w);
const shares = (a, b) => [...a].some((w) => [...b].some((x) => w === x || bare(w) === bare(x)));
const overlap = (a, b) => { const A = wordsOf(a); const B = wordsOf(b); const n = [...A].filter((w) => [...B].some((x) => bare(w) === bare(x))).length; return n / Math.max(1, Math.min(A.size, B.size)); };
const minus = (a, b) => { const rest = [...b]; return a.filter((n) => { const i = rest.indexOf(n); if (i < 0) return true; rest.splice(i, 1); return false; }); };

export function patchFromSummary(visual, before, after) {
  if (!visual?.blocks) return null;
  const was = new Set(before);
  const now = new Set(after);
  const added = after.filter((l) => !was.has(l));
  const removed = before.filter((l) => !now.has(l));
  if (!added.length) return null;
  const copy = structuredClone(visual);
  const els = elementsOf(copy);
  let changed = 0;
  const used = new Set();
  for (const line of added) {
    const pair = removed.filter((r) => !used.has(r)).map((r) => [r, overlap(r, line)]).sort((x, y) => y[1] - x[1])[0];
    if (!pair || pair[1] < 0.5) return null;
    used.add(pair[0]);
    const gone = minus(numbersIn(pair[0]), numbersIn(line));
    const came = minus(numbersIn(line), numbersIn(pair[0]));
    if (!gone.length && !came.length) continue;
    if (gone.length !== 1 || came.length !== 1) return null;
    const [from, to] = [gone[0], came[0]];
    const words = wordsOf(line);
    const hits = els.filter((e) => (e.kind === 'row' && e.obj.qty === from && shares(wordsOf(e.obj.label), words))
      || (e.kind === 'tile' && numbersIn(e.obj.value).length === 1 && numbersIn(e.obj.value)[0] === from && shares(wordsOf(e.obj.label), words)));
    if (hits.length !== 1) return null;
    const [hit] = hits;
    if (hit.kind === 'row') hit.obj.qty = to;
    else hit.obj.value = hit.obj.value.replace(/\d[\d,.]*/, to.toLocaleString('en-US'));
    changed += 1;
  }
  return changed ? { visual: copy, changed } : null;
}
