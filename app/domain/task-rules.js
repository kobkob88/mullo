export const EN_VERB = /^(?:call|email|e-mail|send|text|message|whatsapp|check|book|pay|ask|follow|invoice|buy|talk|get|order|schedule|review|fix|write|remind|tell|bring|pick|prepare|update|finish|submit|cancel|confirm|return|renew|print|sign|reply|meet|visit|clean|wash|take|make|find|go|draft|plan|arrange|contact|look|set|move|share|research|test|try|reach|discuss|organize|organise|clarify|collect|deliver|ship|transfer|follow-up)\b/i;
export const HE_NOT_VERB = /^(?:למרות|לפני|לגבי|לכן|לא|לפעמים|לדעתי|לי|לך|לו|לה|לנו|לכם|להם|לפי|למה|לאן|לפחות|למשל|לגמרי)(?![֐-׿])/;
export const FILLER = /^(?:בסדר|אוקיי|אוקי|טוב|כן|לא|יופי|סבבה|נכון|ok|okay|thanks|thank you|right|yes|no|sure|great|fine)[.!?,]*$/i;
const ASIDE = /^(?:although|even though|but|because|since|unless|whereas|though)\b/i;
const ALREADY = /שכבר|כבר (?:קנינו|עשינו|שילמנו|שלחנו|קניתי|עשיתי|שילמתי|שלחתי)|\balready (?:bought|done|paid|sent|booked|ordered)\b/i;
const HEBREW = /[֐-׿]/;

const clean = (s) => String(s ?? '').trim().replace(/^(?:and|then|also)\s+/i, '').replace(/^ו(?=ל)/, '');

export function startsTask(part) {
  const p = clean(part);
  if (HEBREW.test(p[0] ?? '')) return /^ל[֐-׿]{2,}/.test(p) && !HE_NOT_VERB.test(p);
  return EN_VERB.test(p);
}

const HE_SOMEONE_WILL = /^[֐-׿'"׳״-]{2,}(?:\s+[֐-׿'"׳״-]+){0,2}\s+[יתנ][֐-׿]{2,}(?:\s|$)/;

const words = (s) => String(s ?? '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
function nearWord(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  const rest = (s, skip) => s.slice(i + skip);
  return rest(a, 1) === rest(b, 1) || rest(a, 1) === rest(b, 0) || rest(a, 0) === rest(b, 1);
}
export function sameTask(a, b) {
  const [x, y] = [words(a), words(b)].sort((p, q) => p.length - q.length);
  if (!x.length) return false;
  const shared = x.filter((w) => y.some((v) => nearWord(w, v))).length;
  if (shared === x.length && (x.length >= 3 || x.length === y.length)) return true;
  return shared / (x.length + y.length - shared) >= 0.8;
}

export function isPlausibleTask(label) {
  const p = clean(label).replace(/[.!?]+$/, '');
  if (p.length < 3 || FILLER.test(p) || ASIDE.test(p) || ALREADY.test(p)) return false;
  if (HEBREW.test(p[0])) return startsTask(p) || (HE_SOMEONE_WILL.test(p) && p.split(/\s+/).length >= 3);
  return p.split(/\s+/).length >= 2 || startsTask(p);
}
