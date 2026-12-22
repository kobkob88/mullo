import { TEMPLATES, templateById, cleanTemplate, parseTemplateText, MAX_CUSTOM_TEMPLATES } from './templates.js';
import { getSettings, updateSettings } from '../core/settings.js';
import { newId } from '../core/ids.js';

export const customFormats = () => getSettings().templates.map(cleanTemplate).filter(Boolean);
export const allFormats = () => [...TEMPLATES, ...customFormats()];
export const formatFor = (id) => templateById(id, customFormats());

export function engineTemplate(id) {
  const t = formatFor(id);
  return t.custom ? t : t.id;
}

export function saveFormat({ id = null, label, text, withTasks = true, style }) {
  const list = customFormats();
  const editing = id && list.some((t) => t.id === id);
  if (!editing && list.length >= MAX_CUSTOM_TEMPLATES) {
    return { ok: false, error: `You can keep up to ${MAX_CUSTOM_TEMPLATES} of your own formats - delete one first.` };
  }
  const fid = editing ? id : `c_${newId().replace(/[^a-f0-9]/g, '').slice(0, 12)}`;
  const t = parseTemplateText({ id: fid, label, text, withTasks, style });
  if (!t) return { ok: false, error: 'Give it a name and at least one section.' };
  updateSettings({ templates: editing ? list.map((x) => (x.id === id ? t : x)) : [...list, t] });
  return { ok: true, template: t };
}

export function deleteFormat(id) {
  const s = getSettings();
  updateSettings({
    templates: customFormats().filter((t) => t.id !== id),
    ...(s.template === id ? { template: 'voice_note' } : {}),
  });
}
