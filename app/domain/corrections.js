const MAX_MEANT_WORDS = 4;
const MAX_HEARD_WORDS = 6;
const MAX_ENTRY = 60;

const words = (text) => String(text ?? '').split(/\s+/).filter(Boolean);
const norm = (w) => w.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLocaleLowerCase();

function replacedRuns(before, after, key) {
  const a = words(before);
  const b = words(after);
  const na = a.map(key);
  const nb = b.map(key);
  const L = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      L[i][j] = na[i] === nb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  let del = [];
  let ins = [];
  const flush = () => {
    if (del.length && ins.length) out.push({ heard: del.join(' '), meant: ins.join(' ') });
    del = [];
    ins = [];
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && na[i] === nb[j]) { flush(); i += 1; j += 1; } else if (j < b.length && (i >= a.length || L[i][j + 1] >= L[i + 1][j])) { ins.push(b[j]); j += 1; } else { del.push(a[i]); i += 1; }
  }
  flush();
  return out;
}

export function phraseChanges(before, after) {
  const seen = new Set();
  return replacedRuns(before, after, norm)
    .map(({ heard, meant }) => ({ heard: strip(heard), meant: strip(meant) }))
    .filter(({ heard, meant }) => heard && meant
      && words(meant).length <= MAX_MEANT_WORDS && words(heard).length <= MAX_HEARD_WORDS
      && norm(heard.replace(/\s/g, '')) !== norm(meant.replace(/\s/g, ''))
      && teachEntry(meant, heard).length <= MAX_ENTRY)
    .filter(({ heard, meant }) => {
      const k = `${norm(heard)}→${norm(meant)}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

const strip = (s) => s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

export const teachEntry = (meant, heard) => `${meant} (heard as ${heard})`;

export function parseTeachEntry(entry) {
  const m = /^(.+?) \(heard as (.+)\)$/.exec(String(entry ?? '').trim());
  return m ? { word: m[1].trim(), heardAs: m[2].trim() } : null;
}

export function newTeachings(changes, vocabulary) {
  const have = new Set((vocabulary ?? []).map((v) => String(v).toLocaleLowerCase()));
  return changes.filter(({ heard, meant }) => !have.has(teachEntry(meant, heard).toLocaleLowerCase()));
}

const MAX_FIX_WORDS = 8;
export const MAX_FIXES = 40;

export function lineFixes(before, after) {
  return replacedRuns(before, after, strip)
    .map(({ heard, meant }) => ({ heard: strip(heard), meant: strip(meant) }))
    .filter(({ heard, meant }) => heard && meant && heard !== meant
      && words(heard).length <= MAX_FIX_WORDS && words(meant).length <= MAX_FIX_WORDS);
}

export function mergeFixes(kept, added) {
  const fresh = (added ?? []).filter((f) => f?.heard && f?.meant);
  const old = (Array.isArray(kept) ? kept : []).filter((f) => f?.heard && f?.meant);
  const undoes = (a, f) => a.heard === f.meant && a.meant === f.heard;
  const out = [];
  for (const f of [
    ...fresh.filter((a) => !old.some((f) => undoes(a, f))),
    ...old.filter((f) => !fresh.some((a) => undoes(a, f))),
  ]) {
    if (f.heard === f.meant || out.some((o) => o.heard === f.heard)) continue;
    out.push({ heard: String(f.heard), meant: String(f.meant) });
  }
  return out.slice(0, MAX_FIXES);
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w, anyCase) => new RegExp(`(?<![\\p{L}\\p{N}]|\\p{N}[.,])${escape(w)}(?![\\p{L}\\p{N}]|[.,]\\p{N})`, anyCase ? 'giu' : 'gu');

export function fixWord(text, heard, meant, { anyCase = false } = {}) {
  let count = 0;
  const swap = (part) => part.replace(wordRe(heard, anyCase), (found) => {
    if (found === meant) return found;
    count += 1;
    return meant;
  });
  const s = String(text ?? '');
  const holds = anyCase ? meant.toLowerCase().includes(heard.toLowerCase()) && meant.length > heard.length : meant.includes(heard);
  const out = holds ? s.split(meant).map(swap).join(meant) : swap(s);
  return { text: out, count };
}

export function applyFixes(segments, fixes) {
  const list = mergeFixes(fixes, []);
  if (!list.length) return segments;
  return segments.map((s) => {
    let text = String(s.text ?? '');
    for (const { heard, meant } of list) text = fixWord(text, heard, meant).text;
    return text === s.text ? s : { ...s, text };
  });
}

export function fixInNote({ segments = [], summary = null, sections = [], actions = [], title = null }, heard, meant) {
  const counts = { title: 0, transcript: 0, summary: 0, sections: 0, tasks: 0 };
  const fix = (text, where) => {
    if (typeof text !== 'string') return text;
    const r = fixWord(text, heard, meant, { anyCase: true });
    counts[where] += r.count;
    return r.count ? r.text : text;
  };
  const outSegments = (segments ?? []).map((s) => {
    const text = fix(s.text, 'transcript');
    return text === s.text ? s : { ...s, text };
  });
  const outSummary = summary?.blocks
    ? { ...summary, blocks: summary.blocks.map((b) => ({ ...b, items: (b.items ?? []).map((i) => fix(i, 'summary')) })) }
    : summary;
  const outSections = (sections ?? []).map((s) => {
    const title = fix(s.title, 'sections');
    const sum = fix(s.summary, 'sections');
    return title === s.title && sum === s.summary ? s : { ...s, title, summary: sum };
  });
  const outActions = [];
  for (const a of actions ?? []) {
    const label = fix(a.label, 'tasks');
    const context = fix(a.context, 'tasks');
    if (label !== a.label || context !== a.context) outActions.push({ ...a, label, context });
  }
  const outTitle = fix(title, 'title');
  const count = counts.title + counts.transcript + counts.summary + counts.sections + counts.tasks;
  return { title: outTitle, segments: outSegments, summary: outSummary, sections: outSections, actions: outActions, counts, count };
}

export const fixesAsVocabulary = (fixes) => mergeFixes(fixes, [])
  .map((f) => teachEntry(f.meant, f.heard))
  .filter((e) => e.length <= MAX_ENTRY);
