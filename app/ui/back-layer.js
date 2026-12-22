const open = [];
let steps = 0;
let owed = 0;
let quiet = 0;

export function openLayer(close) {
  if (open.includes(close)) return;
  open.push(close);
  steps += 1;
  history.pushState({ mulloLayer: (history.state?.mulloLayer ?? 0) + 1, mulloDepth: history.state?.mulloDepth }, '', location.href);
}

export function closeLayer(close) {
  const i = open.lastIndexOf(close);
  if (i < 0) return;
  open.splice(i, 1);
  if (!steps) return;
  steps -= 1;
  if (owed++) return;
  setTimeout(() => { const n = owed; owed = 0; quiet += 1; history.go(-n); }, 0);
}

export const layerOpen = () => open.length > 0;

export function layerGo(url) {
  if (!steps) { location.href = url; return; }
  open.pop();
  steps -= 1;
  location.replace(url);
}

export function dropLayer(close) {
  const i = open.lastIndexOf(close);
  if (i < 0) return;
  open.splice(i, 1);
  if (steps) steps -= 1;
}

export function stepBack() { history.go(-1 - (history.state?.mulloLayer ?? 0)); }

const afterNext = [];
export function onNextBack(fn) { afterNext.push(fn); }

export function onBack() {
  for (const fn of afterNext.splice(0)) setTimeout(fn, 0);
  if (quiet) { quiet -= 1; return true; }
  if (steps) steps -= 1;
  const close = open.pop();
  if (!close) return false;
  close();
  return true;
}

export function leaveLayers() {
  steps = 0;
  while (open.length) open.pop()();
}
