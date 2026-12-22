import { disk } from '../core/disk.js';

const KEY = 'echo:drafts';

const read = () => {
  const d = disk.get(KEY, {});
  return d && typeof d === 'object' ? d : {};
};

export function noteDraft(el) {
  const key = el?.dataset?.draft;
  if (!key) return;
  const drafts = read();
  if (el.value) drafts[key] = el.value; else delete drafts[key];
  try { disk.set(KEY, drafts); } catch {  }
}

export function clearDraft(key) {
  const drafts = read();
  if (!(key in drafts)) return;
  delete drafts[key];
  try { disk.set(KEY, drafts); } catch {  }
}

export function saveDrafts() {
  for (const el of document.querySelectorAll('[data-draft]')) noteDraft(el);
}

export function restoreDrafts(root = document) {
  const drafts = read();
  let restored = 0;
  for (const el of root.querySelectorAll('[data-draft]')) {
    const value = drafts[el.dataset.draft];
    if (value && !el.value) {
      el.value = value;
      restored += 1;
    }
  }
  return restored;
}
