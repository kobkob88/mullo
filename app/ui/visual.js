import { h, userText, textDir } from './dom.js';
import { formatClock } from '../core/dates.js';
import { cleanVisual, noteLengthMs, widthClass, oneUnit, sameName } from '../domain/visual.js';
import { withOverrides, basisOf } from '../domain/visual-edits.js';
import { fromSummary } from '../domain/visual.js';

const atChip = (ms) => (Number.isFinite(ms)
  ? h('button', { type: 'button', class: 'vis-at', 'aria-label': `Go to ${formatClock(ms)}`, data: { action: 'visual-at', ms } }, formatClock(ms))
  : null);

function makeEd({ id, editing, can }) {
  return (tag, text, { key, field, cls, number = false, label = 'Edit' } = {}) => {
    if (!can || !key) return userText(tag, text, { class: cls });
    if (editing?.key === key && editing.field === field) {
      return h('form', { class: 'vis-editing', data: { action: 'visual-edit-save', id, key, field } },
        h('input', {
          name: 'value', value: String(text ?? ''), dir: 'auto', 'aria-label': label, autocomplete: 'off',
          ...(number ? { inputmode: 'decimal' } : {}), id: 'vis-edit-input',
        }),
        h('button', { type: 'submit', class: 'btn btn--small btn--primary' }, 'Done'),
        h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'visual-edit-cancel', escape: '' } }, 'Cancel'));
    }
    return h(tag, { class: cls },
      h('button', { type: 'button', class: 'vis-edit', dir: 'auto', 'aria-label': `${label}: ${text}`, data: { action: 'visual-edit', key, field } }, String(text ?? '')));
  };
}

const head = (b, ed, tag = 'h2') => h('div', { class: 'vis-block__head' },
  ed(tag, b.title, { key: b._k, field: 'title', cls: 'vis-block__title', label: 'Edit title' }), atChip(b.at_ms));

function itemsBlock(b, ed) {
  const most = new Map();
  for (const c of b.cards.filter((x) => oneUnit(x.rows))) for (const r of c.rows) most.set(sameName(r.unit), Math.max(most.get(sameName(r.unit)) ?? 1, r.qty));
  return h('section', { class: 'vis-block' }, head(b, ed),
    h('div', { class: ['vis-cards', b.cards.length === 1 && 'vis-cards--one'] }, b.cards.map((c) => {
      const bars = oneUnit(c.rows);
      return h('article', { class: 'vis-card' },
        h('div', { class: 'vis-card__head' }, ed('h3', c.title, { key: c._k, field: 'title', cls: 'vis-card__title', label: 'Edit card title' }), atChip(c.at_ms)),
        c.sub ? ed('p', c.sub, { key: c._k, field: 'sub', cls: 'vis-card__sub' }) : null,
        h('ul', { class: 'vis-rows' }, c.rows.map((r) => h('li', { class: 'vis-row' },
          h('div', { class: 'vis-row__line' }, ed('span', r.label, { key: r._k, field: 'label', label: 'Edit item' }),
            h('span', { class: 'vis-row__qty' },
              ed('b', r.qty.toLocaleString(), { key: r._k, field: 'qty', cls: 'vis-num', number: true, label: `Edit the amount of ${r.label}` }),
              r.unit ? ed('span', r.unit, { key: r._k, field: 'unit', cls: 'vis-row__unit', label: 'Edit unit' }) : null)),
          bars ? h('div', { class: 'vis-row__bar', 'aria-hidden': 'true' }, h('span', { class: ['vis-row__fill', widthClass((r.qty / (most.get(sameName(r.unit)) ?? 1)) * 100)] })) : null))),
        c.total ? ed('p', c.total, { key: c._k, field: 'total', cls: 'vis-card__total' }) : null);
    })));
}

function barBlock(b, ed) {
  return h('section', { class: 'vis-block vis-band' }, head(b, ed),
    h('div', { class: 'vis-track', role: 'img', 'aria-label': b.segments.map((s) => `${s.label} ${s.pct}%`).join(', ') },
      b.segments.map((s, i) => h('span', { class: ['vis-track__part', `vis-track__part--${i % 3}`, widthClass(s.pct)] }))),
    h('ul', { class: 'vis-legend' }, b.segments.map((s, i) =>
      h('li', null, h('span', { class: ['vis-legend__dot', `vis-track__part--${i % 3}`], 'aria-hidden': 'true' }),
        ed('span', s.label, { key: s._k, field: 'label' }), ' · ',
        h('span', { dir: 'ltr' }, ed('span', `${s.pct}`, { key: s._k, field: 'pct', number: true, label: 'Edit percent' }), '%')))),
    b.text ? ed('p', b.text, { key: b._k?.replace(/^b\|/, 't|'), field: 'text', cls: 'vis-band__text' }) : null);
}

function stepsBlock(b, ed) {
  return h('section', { class: 'vis-block' }, head(b, ed),
    h('ol', { class: 'vis-steps' }, b.steps.map((s) => h('li', { class: 'vis-step' },
      ed('b', s.label, { key: s._k, field: 'label', cls: 'vis-step__label' }),
      s.detail ? ed('span', s.detail, { key: s._k, field: 'detail', cls: 'vis-step__detail' }) : null))),
    b.note ? ed('p', b.note, { key: b._k?.replace(/^b\|/, 'n|'), field: 'note', cls: 'vis-note' }) : null);
}

function peopleBlock(b, ed) {
  return h('section', { class: 'vis-block' }, head(b, ed),
    h('div', { class: 'vis-people' }, b.people.map((p, i) => h('article', { class: 'vis-person' },
      h('span', { class: ['vis-person__face', i === 0 && 'is-first'], 'aria-hidden': 'true' }, [...p.name][0] ?? ''),
      ed('h3', p.name, { key: p._k, field: 'name', cls: 'vis-person__name', label: 'Edit name' }),
      h('ul', { class: 'vis-person__jobs' }, p.jobs.map((j, k) => ed('li', j, { key: p._j?.[k], field: 'text', label: 'Edit job' })))))));
}

function numbersBlock(b, ed) {
  return h('section', { class: 'vis-block' }, head(b, ed),
    h('div', { class: 'vis-numbers' }, b.items.map((n) => h('div', { class: 'vis-number' },
      ed('b', n.value, { key: n._k, field: 'value', cls: 'vis-number__value vis-num', label: 'Edit number' }),
      ed('span', n.label, { key: n._k, field: 'label', cls: 'vis-number__label' })))));
}

function openBlock(b, ed) {
  return h('section', { class: 'vis-block' }, head(b, ed),
    h('ul', { class: 'vis-open' }, b.items.map((o) => h('li', { class: 'vis-open__item' }, ed('span', o.text, { key: o._k, field: 'text' }), atChip(o.at_ms)))));
}

const DRAW = { items: itemsBlock, bar: barBlock, steps: stepsBlock, people: peopleBlock, numbers: numbersBlock, open: openBlock };

const beta = () => h('span', { class: 'chip chip--plum vis-beta' }, 'Beta');

export function shownVisual(rec, tasks = []) {
  const overrides = Array.isArray(rec?.visual?.overrides) ? rec.visual.overrides : [];
  const fixed = withOverrides(cleanVisual(rec?.visual, { durationMs: noteLengthMs(rec) }), overrides);
  const speakers = Object.values(rec?.speakers ?? {}).filter((s) => typeof s === 'string');
  return fromSummary(fixed, [...basisOf(rec, tasks), ...overrides.map((o) => String(o?.value ?? ''))], { speakers: [...speakers, ...overrides.filter((o) => o?.field === 'name').map((o) => String(o.value))] });
}

export function visualView(rec, { running = false, editable = false, sharing = null, canCopy = false, editing = null, follow = null, tasks = [] } = {}) {
  const visual = shownVisual(rec, tasks);
  const makeButton = (label) => (editable
    ? h('button', { type: 'button', class: 'btn btn--primary', disabled: running, data: { action: 'visual-make', id: rec.id } }, running ? 'Making the visual…' : label)
    : null);
  if (!visual) {
    const failed = rec?.visual_state?.tried;
    return h('div', { class: 'stack vis-empty' },
      h('div', { class: 'row' }, beta(), h('p', { class: 'muted small' }, 'A one-screen picture of this meeting: what was decided, quantities, who does what, what is still open.')),
      running ? h('p', { class: 'notice notice--info', role: 'status' }, 'Making the visual. This takes about a minute.') : null,
      !running && failed ? h('p', { class: 'notice' }, 'The visual didn’t come out last time. Try again.') : null,
      makeButton(failed ? 'Try again' : 'Make visual'));
  }
  const ed = makeEd({ id: rec.id, editing, can: editable && !running });
  const dir = textDir(visual.headline ?? visual.blocks[0]?.title);
  return h('div', { class: 'vis', dir },
    h('div', { class: 'vis-top' }, beta(),
      running ? h('p', { class: 'muted small vis-follow', role: 'status', dir: 'ltr' }, 'Making the visual again…') : null,
      follow === 'stale' && editable && !running
        ? h('div', { class: 'row vis-follow', dir: 'ltr' }, h('span', { class: 'muted small' }, 'Summary changed'),
          h('button', { type: 'button', class: 'btn btn--small', data: { action: 'visual-make', id: rec.id } }, 'Update visual'))
        : null,
      visual.headline ? ed('p', visual.headline, { key: 'headline', field: 'headline', cls: 'vis-headline', label: 'Edit headline' }) : null),
    visual.blocks.map((b) => DRAW[b.type](b, ed)),
    h('div', { class: 'row vis-share', dir: 'ltr', role: 'group', 'aria-label': 'Share this visual' },
      h('button', { type: 'button', class: 'btn btn--small', disabled: Boolean(sharing), data: { action: 'visual-share', id: rec.id, kind: 'png' } }, sharing === 'png' ? 'Making the picture…' : 'Share picture'),
      h('button', { type: 'button', class: 'btn btn--small', disabled: Boolean(sharing), data: { action: 'visual-share', id: rec.id, kind: 'pdf' } }, sharing === 'pdf' ? 'Making the PDF…' : 'Save PDF'),
      canCopy ? h('button', { type: 'button', class: 'btn btn--small btn--ghost', disabled: Boolean(sharing), data: { action: 'visual-share', id: rec.id, kind: 'copy' } }, 'Copy picture') : null),
    h('p', { class: 'muted small vis-foot', dir: 'ltr' }, editable
      ? 'Made from this note’s transcript and summary. Tap any word or number to fix it; tap a time to go to that moment.'
      : 'Made from this note’s transcript. Tap a time to go to that moment.'),
    editable ? h('div', { class: 'row vis-foot', dir: 'ltr' },
      h('button', { type: 'button', class: 'btn btn--ghost btn--small', disabled: running, data: { action: 'visual-make', id: rec.id } }, running ? 'Making the visual…' : 'Make it again'))
      : null);
}
