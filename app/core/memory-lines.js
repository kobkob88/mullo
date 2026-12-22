export const MAX_MEMORY = 100;
export const MEMORY_CHARS = 200;

export function parseMemory(text) {
  const seen = new Set();
  const out = [];
  for (const raw of String(text ?? '').split(/\n+/)) {
    const v = raw.trim().replace(/^[-•*]\s*/, '').replace(/\s+/g, ' ').slice(0, MEMORY_CHARS);
    const key = v.toLocaleLowerCase();
    if (!v || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
    if (out.length >= MAX_MEMORY) break;
  }
  return out;
}

export function memoryWith(memory, line) {
  const list = Array.isArray(memory) ? memory.filter((m) => typeof m === 'string') : [];
  const [clean] = parseMemory(line);
  if (!clean) return { memory: list, result: 'already' };
  if (list.some((m) => m.toLocaleLowerCase() === clean.toLocaleLowerCase())) return { memory: list, result: 'already' };
  if (list.length >= MAX_MEMORY) return { memory: list, result: 'full' };
  return { memory: [...list, clean], result: 'added' };
}
