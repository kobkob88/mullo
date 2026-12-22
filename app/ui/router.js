const ROUTES = [
  [/^#?\/?$/, 'library'],
  [/^#\/library$/, 'library'],
  [/^#\/record$/, 'record'],
  [/^#\/rec\/([\w-]+)$/, 'recording', (m) => ({ id: m[1] })],
  [/^#\/thread\/([\w-]+)$/, 'library', (m) => ({ thread: m[1] })],
  [/^#\/actions(?:\/([\w-]+))?$/, 'actions', (m) => ({ focus: m[1] ?? null })],
  [/^#\/ai$/, 'search', () => ({ mode: 'ask' })],
  [/^#\/ai\/morning$/, 'search', () => ({ mode: 'ask', morning: true })],
  [/^#\/ai\/wrapup$/, 'search', () => ({ mode: 'ask', wrapup: true })],
  [/^#\/ai\/waiting$/, 'search', () => ({ mode: 'ask', waiting: true })],
  [/^#\/ai\/wrapup\/draft\/([\w-]+)$/, 'search', (m) => ({ mode: 'ask', wrapup: true, draft: m[1] })],
  [/^#\/search$/, 'search', () => ({ mode: 'search' })],
  [/^#\/activity$/, 'activity'],
  [/^#\/settings(?:\/(account|mullo-account|subscription|languages|names|memory-import|memory-build|memory-history|memory|mullo-ai|teach|summaries|appearance|keep-audio|server-keep|on-phone|tasks|notifications|developers|ai|storage|connections|claude-requests|google-calendar|google-tasks|google|admin-person-[0-9a-f-]{36}|admin-[a-z-]+|report))?$/, 'settings', (m) => ({ section: m[1] ?? null })],
  [/^#\/more$/, 'settings'],
  [/^#\/welcome$/, 'welcome'],
  [/^#\/dictate$/, 'dictate'],
];

export function parseRoute(hash, { wide = false } = {}) {
  for (const [pattern, screen, params] of ROUTES) {
    const m = pattern.exec(hash ?? '');
    if (!m) continue;
    if (wide && screen === 'recording') return { screen: 'library', params: { open: m[1] } };
    return { screen, params: params ? params(m) : {} };
  }
  return { screen: null, params: {} };
}

export const NAV_FOR = {
  library: 'library', recording: 'library', record: null, actions: 'actions',
  search: 'search', activity: 'settings', settings: 'settings', welcome: null, dictate: 'dictate',
};

const trail = { current: null, previous: null, stack: [], scroll: new Map(), restore: null };
const STACK_MAX = 50;

export function noteRoute(hash, scrollY = 0, { back: knownBack } = {}) {
  if (hash === trail.current) return;
  if (trail.current != null) trail.scroll.set(trail.current, scrollY);
  const below = trail.stack.at(-2) ?? null;
  const at = knownBack ? trail.stack.lastIndexOf(hash) : -1;
  const back = knownBack === undefined ? below != null && hash === below : Boolean(knownBack) && at >= 0;
  if (back) trail.stack.length = knownBack === undefined ? trail.stack.length - 1 : at + 1;
  else {
    trail.stack.push(hash);
    if (trail.stack.length > STACK_MAX) trail.stack.shift();
  }
  trail.restore = back && parseRoute(hash).screen !== 'record' ? (trail.scroll.get(hash) ?? null) : null;
  trail.current = hash;
  trail.previous = trail.stack.at(-2) ?? null;
}

export function takeScrollRestore() {
  const y = trail.restore;
  trail.restore = null;
  return y;
}

const BACK_TO = { actions: 'To do', search: 'Search' };
const cameFrom = () => (trail.previous == null ? null : parseRoute(trail.previous).screen);
const backLabel = (from) => (from === 'search' && parseRoute(trail.previous).params.mode === 'ask' ? 'Mullo AI' : BACK_TO[from]);

export const previousHash = () => trail.previous;

export function backLink() {
  const from = cameFrom();
  if (BACK_TO[from]) return { hash: trail.previous, label: backLabel(from), isPrevious: true };
  if (from === 'library' && parseRoute(trail.previous).params.thread) return { hash: trail.previous, label: 'Thread', isPrevious: true };
  return { hash: '#/library', label: 'Memory', isPrevious: from === 'library' };
}

export function navTab(screen, params = {}) {
  if (screen === 'search') return params?.mode === 'search' ? null : NAV_FOR.search;
  if (screen === 'recording' && BACK_TO[cameFrom()]) {
    return cameFrom() === 'search' && parseRoute(trail.previous).params.mode === 'search' ? null : NAV_FOR[cameFrom()];
  }
  return NAV_FOR[screen];
}

const FROM_OUTSIDE = /^#\/(?:rec|actions)\/[\w-]+$/;
export const needsLibraryBelow = (hash, state) => FROM_OUTSIDE.test(hash ?? '') && typeof state?.mulloDepth !== 'number';

export function renameRoute(from, to) {
  if (trail.current !== from) return;
  trail.current = to;
  if (trail.stack.at(-1) === from) trail.stack[trail.stack.length - 1] = to;
  if (trail.scroll.has(from)) { trail.scroll.set(to, trail.scroll.get(from)); trail.scroll.delete(from); }
}

export function resetTrail() {
  Object.assign(trail, { current: null, previous: null, restore: null });
  trail.stack.length = 0;
  trail.scroll.clear();
}
