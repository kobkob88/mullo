const memory = new Map();

function store() {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {  }
  return null;
}

export const disk = {
  get(key, fallback) {
    const s = store();
    const raw = s ? s.getItem(key) : memory.get(key);
    if (raw == null) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
  },
  set(key, value) {
    const raw = JSON.stringify(value);
    const s = store();
    if (s) s.setItem(key, raw); else memory.set(key, raw);
  },
  remove(key) {
    const s = store();
    if (s) s.removeItem(key); else memory.delete(key);
  },

  dump(prefix) {
    const s = store();
    const keys = s ? Array.from({ length: s.length }, (_, i) => s.key(i)) : [...memory.keys()];
    return keys.filter((k) => k?.startsWith(prefix)).sort().map((k) => [k, s ? s.getItem(k) : memory.get(k)]);
  },
  restore(entries) {
    const s = store();
    for (const [k, raw] of entries) {
      if (s) { if (s.getItem(k) == null) s.setItem(k, raw); } else if (!memory.has(k)) memory.set(k, raw);
    }
  },
};
