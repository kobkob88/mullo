import { newId } from './ids.js';

export const SECTIONS = [
  { key: 'about', title: 'About me' },
  { key: 'people', title: 'People' },
  { key: 'work', title: 'Work & projects' },
  { key: 'names', title: 'Names & words', vocabulary: true },
  { key: 'notes', title: 'How I want my notes' },
];
export const LINE_SECTIONS = SECTIONS.filter((s) => !s.vocabulary).map((s) => s.key);
export const SECTION_TITLE = Object.fromEntries(SECTIONS.map((s) => [s.key, s.title]));
export const BY = ['you', 'mullo', 'teach', 'claude', 'import'];
export const MAX_DOC_CHARS = 8000;
export const MAX_LINES = 100;
export const LINE_CHARS = 200;
export const MAX_CHANGES = 30;
export const MAX_VERSIONS = 10;

const low = (s) => String(s ?? '').toLocaleLowerCase();
const LONG_DASH = new RegExp(String.fromCharCode(8212), 'g');
const tidy = (s) => String(s ?? '').replace(LONG_DASH, '-').replace(/^[\s\-•*·]+/, '').replace(/\s+/g, ' ').trim().slice(0, LINE_CHARS);
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isStamp = (v) => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));
const safeId = (v) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : null);

export const emptyDoc = () => ({ v: 1, lines: [], changes: [], tidied: null });

export function cleanLine(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const text = tidy(raw.text);
  if (!text) return null;
  return {
    id: safeId(raw.id) ?? newId(),
    section: LINE_SECTIONS.includes(raw.section) ? raw.section : sectionGuess(text),
    text,
    by: BY.includes(raw.by) ? raw.by : 'you',
    ...(safeId(raw.from_note) ? { from_note: raw.from_note } : {}),
    at: isStamp(raw.at) ? raw.at : null,
  };
}

const cleanChange = (raw) => {
  if (!raw || typeof raw !== 'object' || !safeId(raw.id)) return null;
  const list = (x) => (Array.isArray(x) ? x.map(cleanLine).filter(Boolean).slice(0, MAX_LINES) : []);
  return {
    id: raw.id,
    kind: ['add', 'change', 'remove', 'tidy', 'import', 'build', 'edit', 'sync'].includes(raw.kind) ? raw.kind : 'edit',
    at: isStamp(raw.at) ? raw.at : null,
    by: BY.includes(raw.by) ? raw.by : 'you',
    ...(safeId(raw.from_note) ? { from_note: raw.from_note } : {}),
    ...(raw.said ? { said: tidy(raw.said).slice(0, 300) } : {}),
    ...(raw.note_title ? { note_title: tidy(raw.note_title).slice(0, 120) } : {}),
    before: list(raw.before),
    after: list(raw.after),
    ...(raw.undone === true ? { undone: true } : {}),
  };
};

export function cleanDoc(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.lines)) return emptyDoc();
  const seen = new Set();
  const ids = new Set();
  const lines = [];
  for (const l of raw.lines.map(cleanLine).filter(Boolean)) {
    if (seen.has(low(l.text)) || lines.length >= MAX_LINES) continue;
    if (ids.has(l.id)) l.id = newId();
    seen.add(low(l.text));
    ids.add(l.id);
    lines.push(l);
  }
  return {
    v: 1,
    lines: inOrder(lines),
    changes: (Array.isArray(raw.changes) ? raw.changes : []).map(cleanChange).filter(Boolean).slice(-MAX_CHANGES),
    tidied: isDay(raw.tidied) ? raw.tidied : null,
  };
}

const inOrder = (lines) => LINE_SECTIONS.flatMap((s) => lines.filter((l) => l.section === s));

export const flatOf = (doc) => (doc?.lines ?? []).map((l) => l.text);

export const sectionsOf = (doc, vocabulary = []) => SECTIONS.map((s) => ({
  key: s.key, title: s.title, vocabulary: s.vocabulary === true,
  lines: s.vocabulary ? [...vocabulary] : (doc?.lines ?? []).filter((l) => l.section === s.key),
}));

export const docChars = (doc, vocabulary = []) => (doc?.lines ?? []).reduce((n, l) => n + l.text.length, 0)
  + (vocabulary ?? []).reduce((n, v) => n + String(v).length, 0);

const HABIT = /\b(don'?t|do not|never|always|no tasks?|tasks? for|summar(y|ies)|notes?|write|wording|title|translate|bullet|keep .* in (english|hebrew)|format)\b|(אל ת|לא לכתוב|תמיד|אף פעם|סיכום|משימ)/iu;
const ABOUT = /^(i|i'm|i am|my|me)\b|^(אני|שלי)\b/iu;
const ROLE = '(wife|husband|partner|son|daughter|kid|child|mother|father|mom|dad|brother|sister|friend|boss|manager|colleague|cofounder|co-founder|accountant|lawyer|supplier|client|customer|designer|developer|assistant|contractor|investor|neighbou?r|teacher|coach|landlord|agent|rep|contact|ceo|cto|cfo)';
const PERSON = new RegExp(String.raw`^[\p{Lu}\p{Lo}][\p{L}'-]+(\s[\p{Lu}][\p{L}'-]+)?\s+(handles|works|runs|leads|manages|owns|takes care|is (my|our|the|a|an|his|her|their)( new| old| main)? ([\p{L}-]+ )?${ROLE}\b)|\b(my|our)\s+${ROLE}\b|(אשתי|בעלי|הבן שלי|הבת שלי|אמא שלי|אבא שלי|חבר שלי|הבוס|רואה החשבון|הספק)`, 'iu');
export function sectionGuess(text) {
  const t = String(text ?? '');
  if (HABIT.test(t)) return 'notes';
  if (ABOUT.test(t)) return 'about';
  if (PERSON.test(t)) return 'people';
  return 'work';
}

const KEPT_OUT = [
  ['secret', /\b(password|passcode|pin( code)?|login|username|api key|token|secret|ssn|social insurance|passport|iban|routing|account (number|no)|credit card|cvv)\b|סיסמ|קוד סודי|תעודת זהות|מספר חשבון|כרטיס אשראי/iu],
  ['number', /\d[\d\s-]{6,}\d/u],
  ['money', /[$€£₪¥]\s?\d|\d\s?[$€£₪¥]|\b\d[\d,.]*\s?(k|m)?\s?(dollars?|usd|cad|eur|euros?|nis|shekels?|bucks|pounds)\b|\b(salary|owes? me|debt|loan|mortgage|net worth|income)\b|ש"ח|שקל|משכורת|חוב|הלוואה|משכנתא/iu],
  ['health', /\b(diagnos\w*|illness|disease|cancer|diabet\w*|depress\w*|anxiety|adhd|autis\w*|pregnan\w*|therap\w*|medication|meds|pills?|surgery|hospital\w*|doctor'?s? appointment|symptoms?|allerg\w*|disorder|sick|mental health)\b|אבחנ|מחלה|סרטן|סוכרת|דיכאון|חרדה|הריון|בהריון|תרופ|ניתוח|בית חולים|טיפול פסיכולוגי/iu],
  ['religion', /\b(religio\w*|church|mosque|synagogue|pray(s|ing|er)?|god|jesus|allah|torah|bible|quran|kosher|halal|shabbat|atheis\w*|christian|muslim|jewish|catholic|orthodox)\b|דתי|דת |בית כנסת|מתפלל|תפילה|כשרות|שבת/iu],
  ['politics', /\b(politic\w*|votes?|voted|election|party member|liberal|conservative|left-wing|right-wing|democrat|republican|likud|labor party|trump|netanyahu)\b|פוליטי|בחירות|הצביע|ליכוד|ימני|שמאלני/iu],
  ['private', /\b(divorc\w*|affair|cheat(s|ed|ing)?|breakup|broke up|sexual\w*|gay|lesbian|arrest\w*|criminal record|in jail|rehab|addict\w*)\b|גירושין|התגרש|רומן|נעצר|מכור/iu],
];
export function privateKind(text) {
  const t = String(text ?? '');
  for (const [why, re] of KEPT_OUT) if (re.test(t)) return why;
  return null;
}

const KIN = "wife|husband|spouse|partner|girlfriend|boyfriend|fianc[eé]e?|son|daughter|kid|child|baby|mother|father|mom|mum|dad|brother|sister|friend|boss|manager|colleague|coworker|co-worker|neighbou?r|cousin|uncle|aunt|nephew|niece|grandmother|grandfather|grandma|grandpa|roommate|accountant|lawyer|supplier|client|customer|employee|contractor";
const KIN_HE = 'אשתי|אשתו|אישה|בעלי|בעלה|בעל|בן זוגי|בת זוגי|הבן|הבת|בני|בתי|בן|בת|אמא|אבא|אחי|אחותי|אח|אחות|חבר|חברה|הבוס|השותף|השותפה|השכן|השכנה';
const RELATION = `(?<![\\p{L}])(?:${KIN}|${KIN_HE})(?![\\p{L}])`;
const ASSISTANT = '(?<![\\p{L}])(?:claude|chat ?gpt|gpt|gemini|mullo|siri|alexa|copilot|grok|perplexity|deepseek|bixby|cortana|google assistant|קלוד|קלאוד|מולו|ג׳מיני|ג\'מיני|סירי|אלקסה)(?![\\p{L}])';
const rx = (s) => new RegExp(s, 'iu');
const AS_PERSON = [
  rx(`${RELATION}(?:\\s+(?:שלי|שלו|שלה))?(?:['’]s name)?\\s*(?:[,:(-]|is|named|called|whose name is|who is|בשם|ושמה|ושמו|שמה|שמו|קוראים לה|קוראים לו)?\\s*${ASSISTANT}`),
  rx(`${ASSISTANT}\\s*(?:[,:(=-]|is|היא|הוא)\\s*(?:[\\p{L}'’]+\\s+){0,3}${RELATION}`),
];
const named = (x) => `(?:(?:name(?:['’]s| is| was)|named|called)\\s+${x}|(?:שמה|שמו|השם שלה|השם שלו|קוראים לה|קוראים לו|בשם)\\s+(?:הוא\\s+)?${x})`;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function guessedName(text, { said = '', before = '', lines = [] } = {}) {
  const t = String(text ?? '').replace(/\s+/g, ' ');
  const quote = String(said ?? '').replace(/\s+/g, ' ');
  const was = String(before ?? '');
  const isPerson = (s) => AS_PERSON.some((re) => re.test(s));
  if (isPerson(t) && !isPerson(was) && !rx(named(ASSISTANT)).test(quote)) return 'assistant';
  for (const m of quote.matchAll(new RegExp(`${RELATION}(?:\\s+(?:שלי|שלו|שלה))?\\s+([\\p{L}][\\p{L}'’-]+)`, 'giu'))) {
    const name = m[1].replace(/['’]s$/u, '');
    if (!/^[\p{Lu}\p{Lo}]/u.test(name)) continue;
    const has = rx(`(?<![\\p{L}])${esc(name)}(?![\\p{L}])`);
    if (!has.test(t) || has.test(was) || rx(named(esc(name))).test(quote)) continue;
    const kin = m[0].match(rx(RELATION))[0];
    const about = rx(`(?<![\\p{L}])${esc(kin)}(?![\\p{L}])`);
    if (about.test(was) || (!was && lines.some((l) => about.test(l) && !has.test(l)))) return 'aside';
  }
  return null;
}

export function docFromMemory(memory, { at = null } = {}) {
  const lines = (Array.isArray(memory) ? memory : []).filter((m) => typeof m === 'string')
    .map((text) => cleanLine({ text, by: 'you', at }));
  return cleanDoc({ lines });
}

export function reconcile(doc, memory, { at = null, by = 'mullo', hint = null } = {}) {
  const d = cleanDoc(doc);
  const want = (Array.isArray(memory) ? memory : []).filter((m) => typeof m === 'string').map(tidy).filter(Boolean);
  const wanted = new Set(want.map(low));
  const have = new Set(d.lines.map((l) => low(l.text)));
  const gone = d.lines.filter((l) => !wanted.has(low(l.text)));
  const added = [];
  for (const text of want) {
    if (have.has(low(text))) continue;
    have.add(low(text));
    const h = typeof hint === 'function' ? hint(text) : null;
    added.push(cleanLine({ text, by: h?.by ?? by, section: h?.section, from_note: h?.from_note, at }));
  }
  if (!gone.length && !added.length) return { doc: d, change: null };
  const lines = inOrder([...d.lines.filter((l) => !gone.includes(l)), ...added]);
  const change = { id: newId(), kind: 'sync', at, by: added[0]?.by ?? 'you', before: gone, after: added };
  return { doc: { ...d, lines, changes: [...d.changes, change].slice(-MAX_CHANGES) }, change };
}

export function applyEdit(doc, edit, { by = 'mullo', from_note = null, at = null, kind = null, mayTouchYours = false, vocabulary = [], said = null, note_title = null } = {}) {
  const d = cleanDoc(doc);
  const op = edit?.op;
  const text = tidy(edit?.text);
  const target = edit?.line ? d.lines.find((l) => l.id === edit.line) : null;
  const done = (lines, before, after, result) => {
    const change = {
      id: newId(), kind: kind ?? (op === 'add' ? 'add' : op === 'change' ? 'change' : 'remove'), at, by,
      ...(from_note ? { from_note } : {}), ...(said ? { said: tidy(said).slice(0, 300) } : {}), ...(note_title ? { note_title } : {}),
      before, after,
    };
    return { doc: { ...d, lines: inOrder(lines), changes: [...d.changes, change].slice(-MAX_CHANGES) }, result, change };
  };
  const no = (result) => ({ doc: d, result, change: null });
  if (op === 'add' || op === 'change') {
    if (!text || text.length < 3) return no('already');
    if (by !== 'you' && privateKind(text)) return no('private');
    if (by !== 'you' && !mayTouchYours && guessedName(text, { said: said ?? '', before: target?.text ?? '', lines: d.lines.map((l) => l.text) })) return no('unsure_name');
  }
  if (op === 'add') {
    if (d.lines.some((l) => low(l.text) === low(text))) return no('already');
    if (d.lines.length >= MAX_LINES || docChars(d, vocabulary) + text.length > MAX_DOC_CHARS) return no('full');
    const line = cleanLine({ text, section: edit.section, by, from_note, at });
    return done([...d.lines, line], [], [line], 'added');
  }
  if (!target) return no('gone');
  if (target.by === 'you' && by !== 'you' && !mayTouchYours) return no('yours');
  if (op === 'change') {
    if (low(target.text) === low(text) && (!edit.section || edit.section === target.section)) return no('already');
    if (d.lines.some((l) => l.id !== target.id && low(l.text) === low(text))) return no('already');
    if (docChars(d, vocabulary) - target.text.length + text.length > MAX_DOC_CHARS) return no('full');
    const line = { ...target, text, ...(LINE_SECTIONS.includes(edit.section) ? { section: edit.section } : {}), by: by === 'you' ? 'you' : by, at, ...(from_note ? { from_note } : {}) };
    return done(d.lines.map((l) => (l.id === target.id ? line : l)), [target], [line], 'changed');
  }
  if (op === 'remove') return done(d.lines.filter((l) => l.id !== target.id), [target], [], 'removed');
  return no('already');
}

export function undoChange(doc, changeId, { at = null } = {}) {
  const d = cleanDoc(doc);
  const c = d.changes.find((x) => x.id === changeId);
  if (!c || c.undone) return { doc: d, result: 'gone' };
  const now = new Map(d.lines.map((l) => [l.id, l]));
  const untouched = (l) => now.has(l.id) && now.get(l.id).text === l.text;
  const afterIds = new Set(c.after.filter(untouched).map((l) => l.id));
  const lines = d.lines.filter((l) => !afterIds.has(l.id));
  const texts = new Set(lines.map((l) => low(l.text)));
  for (const b of c.before) {
    if (lines.some((l) => l.id === b.id) || texts.has(low(b.text))) continue;
    lines.push(b);
    texts.add(low(b.text));
  }
  const changes = d.changes.map((x) => (x.id === changeId ? { ...x, undone: true, undone_at: at } : x));
  return { doc: { ...d, lines: inOrder(lines), changes: changes.map(cleanChange).filter(Boolean) }, result: 'undone' };
}

export function editSections(doc, texts, { at = null } = {}) {
  const d = cleanDoc(doc);
  const lines = [];
  const seen = new Set();
  for (const section of LINE_SECTIONS) {
    if (typeof texts?.[section] !== 'string') { lines.push(...d.lines.filter((l) => l.section === section && !seen.has(low(l.text)) && seen.add(low(l.text)))); continue; }
    for (const raw of texts[section].split(/\n+/)) {
      const text = tidy(raw);
      if (!text || seen.has(low(text))) continue;
      seen.add(low(text));
      const was = d.lines.find((l) => low(l.text) === low(text));
      lines.push(was ? { ...was, section } : cleanLine({ text, section, by: 'you', at }));
    }
  }
  const kept = lines.slice(0, MAX_LINES);
  const ids = new Set(kept.map((l) => `${l.id}|${l.section}|${l.text}`));
  const before = d.lines.filter((l) => !ids.has(`${l.id}|${l.section}|${l.text}`));
  const was = new Set(d.lines.map((l) => `${l.id}|${l.section}|${l.text}`));
  const after = kept.filter((l) => !was.has(`${l.id}|${l.section}|${l.text}`));
  if (!before.length && !after.length) return { doc: d, change: null };
  const change = { id: newId(), kind: 'edit', at, by: 'you', before, after };
  return { doc: { ...d, lines: inOrder(kept), changes: [...d.changes, change].slice(-MAX_CHANGES) }, change };
}

export function applyMany(doc, { adds = [], removes = [], moves = [], rewrites = [] }, { kind = 'import', by = 'import', at = null, vocabulary = [] } = {}) {
  const d = cleanDoc(doc);
  const byId = new Map(d.lines.map((l) => [l.id, { ...l }]));
  const before = [];
  const after = [];
  const touch = (l) => { if (!before.some((x) => x.id === l.id)) before.push({ ...l }); };
  for (const id of removes) {
    const l = byId.get(id);
    if (!l || l.by === 'you') continue;
    touch(l);
    byId.delete(id);
  }
  for (const m of moves) {
    const l = byId.get(m?.line);
    if (!l || !LINE_SECTIONS.includes(m.section) || l.section === m.section) continue;
    touch(l);
    l.section = m.section;
  }
  for (const r of rewrites) {
    const l = byId.get(r?.line);
    const text = tidy(r?.text);
    if (!l || l.by === 'you' || !text || privateKind(text) || low(text) === low(l.text)) continue;
    if ([...byId.values()].some((x) => x.id !== l.id && low(x.text) === low(text))) continue;
    touch(l);
    l.text = text;
    l.at = at;
  }
  let left = 0;
  let added = 0;
  const chars = () => [...byId.values()].reduce((n, l) => n + l.text.length, 0) + (vocabulary ?? []).reduce((n, v) => n + String(v).length, 0);
  for (const a of adds) {
    const text = tidy(a?.text);
    if (!text || text.length < 3) continue;
    if ([...byId.values()].some((x) => low(x.text) === low(text))) continue;
    if ((a.by ?? by) !== 'you' && privateKind(text)) { left += 1; continue; }
    if (byId.size >= MAX_LINES || chars() + text.length > MAX_DOC_CHARS) { left += 1; continue; }
    const line = cleanLine({ text, section: a.section, by: a.by ?? by, from_note: a.from_note, at });
    byId.set(line.id, line);
    added += 1;
  }
  const lines = inOrder([...byId.values()]);
  const old = new Map(d.lines.map((l) => [l.id, l]));
  for (const l of lines) {
    const o = old.get(l.id);
    if (!o || o.text !== l.text || o.section !== l.section) after.push(l);
  }
  if (!before.length && !after.length) return { doc: d, change: null, added: 0, left };
  const change = { id: newId(), kind, at, by, before, after };
  return { doc: { ...d, lines, changes: [...d.changes, change].slice(-MAX_CHANGES) }, change, added, left };
}

export function mergeDoc(base, here, there) {
  const h = cleanDoc(here);
  if (!there) return h;
  const t = cleanDoc(there);
  const b = base ? cleanDoc(base) : null;
  const baseOf = new Map((b?.lines ?? []).map((l) => [l.id, l]));
  const hereOf = new Map(h.lines.map((l) => [l.id, l]));
  const removedHere = new Set(b ? [...baseOf.keys()].filter((id) => !hereOf.has(id)) : []);
  const changedHere = (l) => !b || !baseOf.has(l.id) || baseOf.get(l.id).text !== l.text || baseOf.get(l.id).section !== l.section;
  const lines = [];
  const seen = new Set();
  const put = (l) => { if (!seen.has(low(l.text)) && !lines.some((x) => x.id === l.id)) { seen.add(low(l.text)); lines.push(l); } };
  for (const l of t.lines) {
    if (removedHere.has(l.id)) continue;
    const mine = hereOf.get(l.id);
    put(mine && changedHere(mine) ? mine : l);
  }
  for (const l of h.lines) if (!t.lines.some((x) => x.id === l.id) && (!b || !baseOf.has(l.id))) put(l);
  const changes = new Map();
  for (const c of [...t.changes, ...h.changes]) changes.set(c.id, changes.has(c.id) ? { ...changes.get(c.id), ...(c.undone ? { undone: true } : {}) } : c);
  const sorted = [...changes.values()].sort((x, y) => (Date.parse(x.at ?? '') || 0) - (Date.parse(y.at ?? '') || 0));
  return cleanDoc({ lines: inOrder(lines), changes: sorted, tidied: [h.tidied, t.tidied].filter(Boolean).sort().at(-1) ?? null });
}

export function docOfRow(row) {
  const memory = Array.isArray(row?.memory) ? row.memory.filter((m) => typeof m === 'string') : [];
  const kept = row?.extra?.memory_doc;
  return kept && typeof kept === 'object' ? reconcile(cleanDoc(kept), memory, { by: 'you' }).doc : docFromMemory(memory);
}

export const sameDoc = (a, b) => JSON.stringify(cleanDocKey(a)) === JSON.stringify(cleanDocKey(b));
const cleanDocKey = (d) => ({
  l: (d?.lines ?? []).map((l) => [l.id, l.section, l.text, l.by]),
  c: (d?.changes ?? []).map((c) => [c.id, c.undone === true]),
  t: d?.tidied ?? null,
});

export function docForAI(doc) {
  const out = [];
  for (const s of LINE_SECTIONS) {
    const lines = (doc?.lines ?? []).filter((l) => l.section === s);
    if (!lines.length) continue;
    out.push(`# ${SECTION_TITLE[s]}`, ...lines.map((l) => l.text));
  }
  return out;
}

export const docForPass = (doc) => (doc?.lines ?? []).map((l, i) => ({ ref: `m${i + 1}`, id: l.id, section: l.section, text: l.text, by: l.by }));

export function docText(doc, vocabulary = []) {
  const out = ['My Mullo Memory', ''];
  for (const s of sectionsOf(doc, vocabulary)) {
    if (!s.lines.length) continue;
    out.push(s.title, ...(s.vocabulary ? [s.lines.join(', ')] : s.lines.map((l) => `- ${l.text}`)), '');
  }
  return out.join('\n').trim();
}

export const IMPORT_PROMPT = 'List everything you remember about me: who I am, the people and companies in my life, my projects, names and words I use, and how I like answers written. One fact per line, in plain words, no headings.';

export function importLines(text) {
  const seen = new Set();
  const out = [];
  for (const raw of String(text ?? '').split(/\n+/)) {
    const line = tidy(raw.replace(/^\s*(\d+[.)]|[-*•·>#]+)\s*/, '').replace(/\*\*/g, ''));
    if (line.length < 3 || /:$/.test(line) || seen.has(low(line))) continue;
    seen.add(low(line));
    out.push(line);
    if (out.length >= MAX_LINES) break;
  }
  return out;
}

export function importPlan(lines, doc, vocabulary = [], sorted = null) {
  const have = new Set([...(doc?.lines ?? []).map((l) => low(l.text)), ...vocabulary.map(low)]);
  const picked = new Map((Array.isArray(sorted) ? sorted : []).map((s) => [s?.i, s?.section]));
  return lines.map((text, i) => {
    const already = have.has(low(text));
    const kept = privateKind(text);
    const guess = picked.get(i);
    const section = [...LINE_SECTIONS, 'names'].includes(guess) ? guess : looksLikeNames(text) ? 'names' : sectionGuess(text);
    return { i, text, section, already, private: kept, ticked: !already && !kept };
  });
}
const looksLikeNames = (t) => /^[^.!?]{1,80}$/.test(t) && t.split(/,\s*/).length >= 2 && t.split(/,\s*/).every((w) => w.split(' ').length <= 3);

export function withVersion(versions, doc, at) {
  const list = Array.isArray(versions) ? versions.filter((v) => v && Array.isArray(v.lines)) : [];
  const lines = cleanDoc(doc).lines;
  const last = list.at(-1);
  if (last && JSON.stringify(last.lines.map((l) => [l.id, l.text, l.section])) === JSON.stringify(lines.map((l) => [l.id, l.text, l.section]))) return list;
  return [...list, { at, lines }].slice(-MAX_VERSIONS);
}
