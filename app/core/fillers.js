const FILLER_RE = /(\s*,)?\s*(?<![\p{L}\p{M}\p{N}])(?:u+h+|u+m+|uhm+|e+r+m*|hm+|א+ה+|א+מ+|א+ה+מ+)(?![\p{L}\p{M}\p{N}])\s*(,)?/giu;
export function dropFillers(text) {
  const before = String(text ?? '');
  let out = before.replace(FILLER_RE, (m, commaBefore, commaAfter) => {
    if (commaBefore && !commaAfter) return '';
    return /^\p{Lu}/u.test(m.match(/\p{L}/u)?.[0] ?? '') ? ' \u0001' : ' ';
  });
  out = out.replace(/\u0001\s*(\p{Ll})/gu, (_m, c) => c.toUpperCase()).replace(/\u0001/g, '');
  out = out.replace(/\s+([,.?!…])/g, '$1').replace(/\s{2,}/g, ' ').replace(/^[\s,]+/, '').trim();
  if (!out.replace(/[\s,.?!…]/g, '')) return before;
  if (/^\p{Ll}/u.test(out) && /^\p{Lu}/u.test(before.trim())) out = out[0].toUpperCase() + out.slice(1);
  return out;
}
