const FLEETING = new Set(['stamp', 'flip', 'flipMode', 'scrollHere', 'landing', 'say']);
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]';

export function focusKey(el) {
  if (!el?.tagName || el.tagName === 'BODY' || el.tagName === 'HTML') return null;
  if (el.id) return `#${el.id}`;
  const d = el.dataset ?? {};
  const parts = Object.keys(d).filter((k) => !FLEETING.has(k)).sort().map((k) => `${k}=${d[k]}`);
  if (!parts.length) {
    const label = el.getAttribute?.('aria-label') || el.getAttribute?.('name');
    if (!label) return null;
    parts.push(`label=${label}`);
  }
  return `${el.tagName}|${parts.join('&')}`;
}

const NO_TYPING = new Set(['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image', 'hidden']);
export function typesText(el) {
  if (!el?.tagName) return false;
  if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
  return el.tagName === 'INPUT' && !NO_TYPING.has(String(el.type ?? 'text').toLowerCase());
}

export function nextTabIndex(key, index, count, rtl = false) {
  const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[key];
  if (step) return (index + step + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

export function pageTitle(heading) {
  const text = String(heading ?? '').replace(/\s+/g, ' ').trim();
  return text && text !== 'Mullo' ? `${text} - Mullo` : 'Mullo';
}

let wanted = null;
let opener = null;
let dialogOpen = false;
const inerted = new Set();

const topDialog = () => [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].pop() ?? null;
const findByKey = (root, key) => key && [...root.querySelectorAll(FOCUSABLE)].find((el) => focusKey(el) === key);

export function beforeRedraw(view) {
  const key = wanted ?? focusKey(document.activeElement);
  wanted = null;
  const inView = view.contains(document.activeElement);
  const index = inView ? [...view.querySelectorAll(FOCUSABLE)].indexOf(document.activeElement) : -1;
  const onHeading = inView && document.activeElement?.tagName === 'H1';
  return { key, inView, index, onHeading, say: view.querySelector('[data-say]')?.dataset.say ?? null };
}

export function afterRedraw(view, before, { newScreen, first }) {
  const heading = view.querySelector('h1');
  if (heading) document.title = pageTitle(heading.textContent);

  for (const el of inerted) el.inert = false;
  inerted.clear();
  const dialog = topDialog();
  if (dialog) {
    holdInside(dialog);
    if (!dialogOpen) opener = before.key;
    dialogOpen = true;
    if (!dialog.contains(document.activeElement)) {
      const back = findByKey(dialog, before.key);
      (back ?? dialog.querySelector(FOCUSABLE))?.focus({ preventScroll: true });
    }
    return;
  }
  if (dialogOpen) {
    dialogOpen = false;
    const back = findByKey(view, opener) ?? findByKey(document, opener);
    opener = null;
    if (back) { back.focus({ preventScroll: true }); return; }
  }

  const lost = !document.activeElement || document.activeElement === document.body;
  if (newScreen && !first && (lost || !view.contains(document.activeElement))) {
    focusHeading(view, heading);
    return;
  }
  if (lost && before.inView) {
    const back = before.onHeading ? null : findByKey(view, before.key) ?? sameSpot(view, before.index);
    if (back) back.focus({ preventScroll: true });
    else focusHeading(view, heading);
  }
  const say = view.querySelector('[data-say]')?.dataset.say ?? null;
  if (!newScreen && say && before.say && say !== before.say) announce(say);
}

function sameSpot(view, index) {
  if (index < 0) return null;
  const all = [...view.querySelectorAll(FOCUSABLE)].filter((el) => !el.disabled && el.tabIndex >= 0 && !el.closest('[hidden], [inert]'));
  const el = all[Math.min(index, all.length - 1)] ?? null;
  return typesText(el) ? null : el;
}

export const skipToContent = (view) => focusHeading(view, view.querySelector('h1'));

function focusHeading(view, heading) {
  const target = heading ?? view;
  if (target !== view) { target.tabIndex = -1; target.classList.add('focus-target'); }
  target.focus({ preventScroll: true });
}

function holdInside(dialog) {
  for (let node = dialog; node && node !== document.body; node = node.parentElement) {
    for (const sib of node.parentElement?.children ?? []) {
      if (/backdrop/.test(sib.className)) { sib.tabIndex = -1; sib.setAttribute('aria-hidden', 'true'); continue; }
      if (sib === node || sib.inert || sib.id === 'toast' || sib.id === 'announce') continue;
      if (['SCRIPT', 'STYLE'].includes(sib.tagName)) continue;
      sib.inert = true;
      inerted.add(sib);
    }
  }
}

export function announce(text) {
  const box = document.getElementById('announce');
  if (!box || !text) return;
  box.textContent = '';
  setTimeout(() => { box.textContent = text; }, 50);
}

export function onKey(event, view) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return false;
  if (event.key === 'Escape') {
    const dialog = topDialog();
    const close = dialog
      ? dialog.querySelector('[data-action$="-close"]')
      : view.querySelector('[data-escape][data-action]') ?? [...view.querySelectorAll('[aria-expanded="true"][data-action]')].pop();
    if (!close) return false;
    wanted = dialog ? null : focusKey(close);
    close.click();
    return true;
  }
  const tab = event.target?.closest?.('[role="tab"]');
  if (!tab) return false;
  const tabs = [...tab.closest('[role="tablist"]').querySelectorAll('[role="tab"]')];
  const rtl = getComputedStyle(tab).direction === 'rtl';
  const i = nextTabIndex(event.key, tabs.indexOf(tab), tabs.length, rtl);
  if (i == null) return false;
  wanted = focusKey(tabs[i]);
  tabs[i].click();
  return true;
}
