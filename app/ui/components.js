import { h, userText, textDir } from './dom.js';
import { askingFresh, askedQuestions } from '../domain/mullo-ai-feed.js';
import { answerBlocks, inlineParts } from '../domain/answer-rows.js';
import { SOURCES } from '../domain/recordings.js';
import { ACTION_TYPES, taskContext } from '../domain/actions.js';
import { cleanRepeat, describeRepeat } from '../domain/repeat.js';
import { ONE_TAP_LABEL, DRAFT_KIND, draftOf } from '../domain/one-tap.js';
import { isDrafting } from '../domain/task-drafts.js';
import { draftBlock } from './task-draft.js';
import { calendarMenu, calendarMenuOpen } from './calendar-menu.js';
import { isUploading, waitsForInternet } from '../domain/uploads.js';
import { languageGroups, baseCode, DEFAULT_LANGUAGE } from '../core/languages.js';
import { formatClock, formatDuration, relativeDay, timeOfDay, localDate, formatTime } from '../core/dates.js';
import { pauseLabel } from '../core/pauses.js';
import { WAITING_FOR_OK } from '../core/long-note.js';

const STATUS_LABEL = {
  transcribing: 'Transcribing…',
  processing: 'Summarising…',
  ready: null,
  needs_transcript: 'No transcript',
  failed: 'Failed',
  stub: 'Actions only',
};

export function sourceBadge(source) {
  return h('span', { class: ['badge', `badge--${source}`] }, SOURCES[source] ?? source);
}

export const UPLOADING_LABEL = 'Uploading…';

export const WAITING_LABEL = 'Waiting for internet';

export function noteChip(rec) {
  return statusChip(rec.status, { uploading: isUploading(rec), waiting: waitsForInternet(rec) });
}

export function statusChip(status, { uploading = false, waiting = false } = {}) {
  if (waiting && status === 'transcribing') return h('span', { class: ['chip', 'chip--waiting'] }, WAITING_LABEL);
  const label = status === 'transcribing' && uploading ? UPLOADING_LABEL : STATUS_LABEL[status];
  return label ? h('span', { class: ['chip', `chip--${status}`] }, label) : null;
}

export function emptyState(title, body, cta) {
  return h('div', { class: 'empty' },
    h('p', { class: 'empty__title' }, title),
    body ? h('p', { class: 'empty__body' }, body) : null,
    cta ?? null);
}

export const AI_NOTE = 'Mullo AI can make mistakes. Check important info.';
export function aiNote() {
  return h('p', { class: 'ai-note', lang: 'en', dir: 'ltr' }, AI_NOTE);
}

export function pageHeader(title, ...extra) {
  return h('header', { class: 'page-head' }, h('h1', { class: 'page-head__title' }, title), ...extra);
}

function questionLine(x) {
  if (askingFresh(x)) return 'Getting the answer…';
  return x.why === 'limit' ? 'Question waiting · no questions left' : 'Question waiting';
}
export function recordingCard(rec, { openActions = 0, doneActions = 0, select = null, holdAction = null, current = false, tag = null, moved = null, drag = false, claude = null, related = false } = {}) {
  const asked = askedQuestions(rec.answers);
  const answer = asked.find((x) => x.state === 'answered');
  const claudeLine = claude
    ? (claude.result?.body
      ? h('div', { class: 'rec-card__line rec-card__answer small' }, h('span', { class: 'rec-card__claude' }, '✦ Claude: '), userText('bdi', claude.result.body.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,4}\s+/gm, '').replace(/\s+/g, ' ').slice(0, 200)))
      : h('div', { class: 'rec-card__line muted small' }, 'Asked Claude · waiting for the answer'))
    : null;
  const body = [
    h('div', { class: 'rec-card__top' },
      userText('span', rec.title, { class: 'rec-card__title' }),
      rec.confirm_long ? null : noteChip(rec)),
    h('div', { class: 'rec-card__meta' },
      h('span', null, timeOfDay(rec.recorded_at)),
      rec.duration_ms ? h('span', null, formatDuration(rec.duration_ms)) : null,
      tag ? userText('span', tag, { class: 'chip chip--tag' }) : null,
      moved ? userText('span', moved.label, { class: 'chip chip--plum' }) : null,
      rec.transcript_only ? h('span', { class: 'chip' }, 'Transcript only') : null,
      asked.length ? h('span', { class: 'chip chip--question' }, 'Question') : null,
      openActions ? h('span', { class: 'chip chip--actions' }, `${openActions} to do`)
        : doneActions ? h('span', { class: 'chip chip--done' }, '✓ Done') : null,
      related ? h('span', { class: 'thread-card__linked rec-card__related' }, '✦ related') : null),
    claudeLine ?? (answer ? userText('div', `${answer.q}: ${answer.a ?? ''}`, { class: 'rec-card__line rec-card__answer small' })
      : asked.length ? h('div', { class: 'rec-card__line muted small' }, questionLine(asked[0])) : null),
    rec.confirm_long ? h('div', { class: 'rec-card__line muted small' }, WAITING_FOR_OK) : null,
    moved?.tasks?.length ? h('ul', { class: 'rec-card__moved' }, moved.tasks.map((a) => h('li', null,
      h('span', { class: ['rec-card__moved-box', a.status === 'done' && 'is-ticked'], 'aria-hidden': 'true' }),
      userText('span', a.label, { class: a.status === 'done' ? 'is-done' : null })))) : null,
  ];
  if (!select) {
    return h('a', {
      class: ['card', 'rec-card', current && 'is-current'], href: claude ? `#/thread/${rec.id}` : `#/rec/${rec.id}`,
      'aria-current': current ? 'page' : null,
      draggable: drag ? 'true' : holdAction ? 'false' : undefined,
      data: { ...(holdAction ? { hold: holdAction, id: rec.id } : {}), ...(drag ? { dragNote: rec.id, dragTitle: rec.title } : {}) },
    }, body);
  }
  return h('label', { class: ['card', 'rec-card', 'rec-card--pick', select.checked && 'is-picked'], draggable: drag ? 'true' : undefined, data: drag ? { dragNote: rec.id, dragTitle: rec.title } : undefined },
    h('input', {
      type: 'checkbox', class: 'rec-card__pick', checked: select.checked,
      'aria-label': `Select ${rec.title}`, data: { action: 'library-pick', id: rec.id },
    }),
    h('span', { class: 'rec-card__body' }, body));
}

export function threadCard(members, { openActions = 0, doneActions = 0, current = false, drag = false, select = null, tag = null, claude = null } = {}) {
  const first = members[0];
  const last = members.at(-1);
  const total = members.reduce((n, r) => n + (Number(r.duration_ms) || 0), 0);
  const ids = members.map((m) => m.id).join(' ');
  const dragData = drag ? { dragNote: ids, dragTitle: first.title } : undefined;
  const body = [
    h('div', { class: 'rec-card__top' }, userText('span', first.title, { class: 'rec-card__title' })),
    h('div', { class: 'rec-card__meta' },
      h('span', null, timeOfDay(last.recorded_at)),
      h('span', null, `${members.length} notes`),
      total ? h('span', null, formatDuration(total)) : null,
      tag ? userText('span', tag, { class: 'chip chip--tag' }) : null,
      openActions ? h('span', { class: 'chip chip--actions' }, `${openActions} to do`)
        : doneActions ? h('span', { class: 'chip chip--done' }, '✓ Done') : null,
      h('span', { class: 'thread-card__linked' }, '✦ linked')),
    claude?.result?.body
      ? h('div', { class: 'rec-card__line rec-card__answer small' }, h('span', { class: 'rec-card__claude' }, '✦ Claude: '), userText('bdi', claude.result.body.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,4}\s+/gm, '').replace(/\s+/g, ' ').slice(0, 200)))
      : h('div', { class: 'rec-card__line muted small' }, 'Latest: ', userText('bdi', last.title), claude ? ' · asked Claude' : null),
  ];
  if (select) {
    return h('label', { class: ['card', 'rec-card', 'thread-card', 'rec-card--pick', select.checked && 'is-picked'], draggable: drag ? 'true' : undefined, data: dragData },
      h('input', {
        type: 'checkbox', class: 'rec-card__pick', checked: select.checked,
        'aria-label': `Select ${first.title} and its ${members.length - 1} linked note${members.length === 2 ? '' : 's'}`, data: { action: 'library-pick', ids },
      }),
      h('span', { class: 'rec-card__body' }, body));
  }
  return h('a', {
    class: ['card', 'rec-card', 'thread-card', current && 'is-current'], href: `#/thread/${first.id}`,
    draggable: drag ? 'true' : undefined, data: dragData,
  }, body);
}

export function dayHeading(dateStr) {
  return h('h2', { class: 'day-head' }, relativeDay(dateStr));
}

const TYPE_ICON = { create_reminder: '⏰', send_message: '💬', draft_email: '✉️' };

const shortDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
export const repeatText = (action) => describeRepeat(action?.due_date ? cleanRepeat(action.repeat, action.repeat?.start) : null, shortDay);

export function actionRow(action, { recordingTitle = null, today = localDate(), focused = false, open = false, opening = false, flash = null, editing = null, unsure = false, drag = false, ownTag = null, hint = null, tagMenu = null } = {}) {
  const done = action.status === 'done';
  const repeats = repeatText(action);
  const overdue = !done && action.due_date && action.due_date < today;
  const time = action.due_date && action.due_time ? formatTime(action.due_time) : null;
  const dot = () => h('span', { class: 'action-row__sep', 'aria-hidden': 'true' }, '·');
  const high = action.priority === 'high' && !done;
  const line = [
    high ? h('span', { class: 'action-row__high-word' }, 'High priority') : null,
    action.due_date
      ? h('span', { class: overdue ? 'action-row__late' : null },
        overdue ? h('span', { class: 'visually-hidden' }, 'Overdue, ') : null,
        [relativeDay(action.due_date, today), time && `⏰ ${time}`].filter(Boolean).join(' · '))
      : null,
    repeats && !done ? h('span', null, `🔁 ${repeats.split(' · ')[0]}`) : null,
    action.type !== 'create_reminder' ? h('span', null, `${TYPE_ICON[action.type] ?? ''} ${ACTION_TYPES[action.type] ?? ''}`.trim()) : null,
    !done && isDrafting(action.id) ? h('span', null, 'Writing the draft…')
      : !done && DRAFT_KIND[action.type] && draftOf(action) ? h('span', { class: 'action-row__tag' }, '✨ Draft ready') : null,
    ownTag ? userText('span', ownTag, { class: 'chip chip--plum action-row__own-tag' }) : null,
    recordingTitle ? userText('span', recordingTitle, { class: 'action-row__from' }) : null,
    unsure && !done ? checkThis() : null,
  ].filter(Boolean).flatMap((part, i) => (i ? [dot(), part] : [part]));
  return h('li', {
    class: ['action-row', done && 'is-done', overdue && 'is-overdue', focused && 'is-focused', open && 'is-open'], dir: textDir(action.label),
    draggable: drag && !done && !editing ? 'true' : undefined,
    data: { flip: `task-${action.id}`, flipMode: 'size', ...(drag && !done && !editing ? { dragTask: action.id, dragTitle: action.label } : {}) },
  },
    h('label', { class: 'action-row__check' },
      h('input', {
        type: 'checkbox', checked: done, 'aria-label': `Done: ${action.label}`,
        data: { action: 'action-toggle', id: action.id },
      })),
    h('div', { class: 'action-row__body' },
      h('button', {
        type: 'button', class: 'action-row__main', 'aria-expanded': String(open),
        data: { action: 'action-open', id: action.id },
      },
      high ? h('span', { class: 'action-row__high' }, open ? h('span', { class: 'visually-hidden' }, 'High priority. ') : null) : null,
      h('span', { class: 'action-row__label' }, action.label),
      line.length && !open ? h('span', { class: 'action-row__line' }, line) : null),
      hint?.length && !done ? tagHintChips(action, hint) : null,
      open ? actionTools(action, { recordingTitle, today, focused, opening, flash, done, overdue, time, editing, repeats, tagMenu }) : null));
}

export function tagHintChips(action, hint, { note = false } = {}) {
  const take = note ? 'note-tag-hint-take' : 'tag-hint-take';
  return h('div', { class: 'tag-hint', role: 'group', 'aria-label': hint.length > 1 ? `Suggested tags: ${hint.map((t) => t.label).join(' or ')}` : `Suggested tag: ${hint[0].label}` },
    hint.length > 1 ? h('span', { class: 'tag-hint__ask' }, 'Tag?') : null,
    hint.map((t) => userText('button', hint.length > 1 ? t.label : `${t.label}?`, {
      type: 'button', class: 'chip chip--plum tag-hint__take', title: `Move to ${t.label}`,
      data: { action: take, id: action.id, tag: t.id },
    })),
    h('button', { type: 'button', class: 'tag-hint__off', 'aria-label': 'Not now, hide the suggestion', title: 'Hide', data: { action: note ? 'note-tag-hint-off' : 'tag-hint-off', id: action.id } }, '×'));
}

function actionTools(action, { recordingTitle, today, focused, opening, flash, done, overdue, time, editing, repeats, tagMenu = null }) {
  const hasDraft = Boolean(DRAFT_KIND[action.type] && draftOf(action));
  return h('div', { class: ['action-row__tools', opening && 'is-entering'] },
      editing !== null && editing !== undefined
        ? h('form', { class: 'action-row__edit-form', data: { action: 'action-rename', id: action.id, stamp: action.updated_at } },
          h('label', { class: 'visually-hidden', for: `task-edit-${action.id}` }, 'The task\'s words'),
          h('input', {
            id: `task-edit-${action.id}`, name: 'label', value: editing, dir: 'auto', maxlength: '300', autocomplete: 'off',
            class: 'action-row__edit-input', data: { action: 'action-edit-type', on: 'input', id: action.id },
          }),
          h('div', { class: 'row' },
            h('button', { type: 'submit', class: 'btn btn--primary btn--small' }, 'Save'),
            h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'action-edit-cancel', id: action.id } }, 'Cancel')))
        : null,
      taskContext(action) ? userText('p', taskContext(action), { class: 'action-row__context' }) : null,
      h('div', { class: 'action-row__meta' },
        done
          ? h('span', { title: ACTION_TYPES[action.type] }, TYPE_ICON[action.type] ?? '•')
          : h('select', {
            class: ['action-row__type', flash === 'type' && 'is-flash'], 'aria-label': 'What kind of task',
            data: { action: 'action-type', id: action.id },
          }, Object.entries(ACTION_TYPES).map(([value, label]) =>
            h('option', { value, selected: value === action.type }, `${TYPE_ICON[value]} ${label}`))),
        done
          ? (action.due_date ? h('span', { class: 'action-row__due' }, [relativeDay(action.due_date, today), time].filter(Boolean).join(' · ')) : null)
          : h('span', { class: 'action-row__date' },
            h('button', {
              type: 'button', class: ['action-row__due', !action.due_date && 'is-empty', overdue && 'is-late', flash === 'due' && 'is-flash'],
              'aria-label': action.due_date ? `${overdue ? 'Overdue, was due' : 'Due'} ${relativeDay(action.due_date, today)}, change the date` : 'Add a date',
              data: { action: 'action-due-pick' },
            }, action.due_date ? relativeDay(action.due_date, today) : '+ Date'),
            h('input', {
              type: 'date', class: 'action-row__date-input', tabindex: '-1', 'aria-hidden': 'true',
              value: action.due_date ?? '',
              data: { action: 'action-due', id: action.id },
            })),
        !done && action.due_date
          ? h('span', { class: 'action-row__date' },
            h('button', {
              type: 'button', class: ['action-row__due', !time && 'is-empty', flash === 'time' && 'is-flash'],
              'aria-label': time ? `Reminder at ${time}, change the time` : 'Add a time to be reminded',
              data: { action: 'action-due-pick' },
            }, time ? `⏰ ${time}` : '+ Time'),
            h('input', {
              type: 'time', class: 'action-row__date-input', tabindex: '-1', 'aria-hidden': 'true',
              value: action.due_time ?? '',
              data: { action: 'action-time', id: action.id },
            }))
          : null,
        repeats && !done ? h('button', {
          type: 'button', class: 'action-row__due', 'aria-label': `Repeats: ${repeats}. Stop repeating`,
          data: { action: 'action-repeat-stop', id: action.id },
        }, `🔁 ${repeats} ✕`) : null,
        action.priority === 'high' ? h('span', { class: 'chip chip--high' }, 'High') : null,
        tagMenu && !done ? h('select', {
          class: ['action-row__type', 'action-row__tag-pick'], 'aria-label': 'Move this to-do to a tag',
          data: { action: 'action-tag', id: action.id },
        }, tagMenu.options.map((t) => h('option', { value: t.id, selected: t.id === tagMenu.current }, `🏷 ${t.label}`))) : null,
        action.source !== 'device' ? sourceBadge(action.source) : null,
        done || hasDraft ? null : h('button', {
          type: 'button', class: 'action-row__do',
          'aria-haspopup': action.type === 'create_reminder' ? 'menu' : null,
          'aria-expanded': action.type === 'create_reminder' ? String(calendarMenuOpen(action.id)) : null,
          data: { action: 'action-do', id: action.id },
        }, ONE_TAP_LABEL[action.type] ?? 'Open'),
        editing === null || editing === undefined
          ? h('button', {
            type: 'button', id: `task-edit-btn-${action.id}`, class: ['action-row__due', 'action-row__edit'],
            'aria-label': `Edit the words: ${action.label}`,
            data: { action: 'action-edit', id: action.id },
          }, '✎ Edit')
          : null),
      calendarMenu(action),
      draftBlock(action, { focused }),
      recordingTitle && action.recording_id
        ? h('a', { href: `#/rec/${action.recording_id}`, class: 'action-row__rec' }, 'From: ', userText('span', recordingTitle))
        : null);
}

export const checkThis = () => h('span', { class: 'check-this' }, 'check this');
const withCheck = (tag, item, unsure, attrs = {}) => (unsure.has(item)
  ? h(tag, { dir: 'auto', ...attrs }, item, ' ', checkThis())
  : userText(tag, item, attrs));
export function summaryView(summary) {
  if (!summary?.blocks?.length) return emptyState('No summary yet');
  const solo = summary.blocks.length === 1;
  const unsure = new Set(Array.isArray(summary.unsure) ? summary.unsure : []);
  return h('div', { class: ['summary', solo && 'summary--solo'] }, summary.blocks.map((b) =>
    h('section', { class: 'summary__block' },
      solo ? null : userText('h3', b.heading, { class: 'summary__heading' }),
      b.items.length
        ? (b.items.length === 1
          ? withCheck('p', b.items[0], unsure, { class: 'summary__text' })
          : h('ul', { dir: textDir(b.items[0]) }, b.items.map((item) => withCheck('li', item, unsure))))
        : h('p', { class: 'muted' }, 'Nothing here.'))));
}

export function sectionsView(sections) {
  if (!sections?.length) return emptyState('No sections yet');
  return h('ol', { class: 'sections' }, sections.map((s) =>
    h('li', { class: 'sections__item' },
      Number.isFinite(s.start_ms) ? h('span', { class: 'sections__time' }, formatClock(s.start_ms)) : null,
      h('div', null,
        userText('p', s.title, { class: 'sections__title' }),
        s.summary && s.summary !== s.title ? userText('p', s.summary, { class: 'sections__summary' }) : null))));
}

export function languageSelect(attrs, value) {
  const { common, all } = languageGroups([value]);
  const chosen = baseCode(value) ?? DEFAULT_LANGUAGE;
  const opt = ([code, label]) => h('option', { value: code, selected: code === chosen }, label);
  return h('select', attrs,
    h('optgroup', { label: 'Common' }, common.map(opt)),
    h('optgroup', { label: 'All languages' }, all.map(opt)));
}

export function transcriptView(segments, { nameOf = (x) => x, seekable = false, editable = false, editing = null, recordingId = null, cutting = null, cutCard = null, gaps = null } = {}) {
  const cutButton = (i, side, label) => h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'segment-cut-ask', index: i, side } }, label);
  const gapLine = (p) => h('li', { class: 'transcript__gap' }, `${formatClock(p.at_ms)} · ${pauseLabel(p)}`);
  return h('ol', { class: 'transcript' }, segments.map((s, i) => {
    const confirming = cutting === i && cutCard;
    const timed = Number.isFinite(s.start_ms);
    return [...(gaps?.before.get(i) ?? []).map(gapLine), h('li', { class: 'transcript__turn', data: timed ? { ms: s.start_ms } : null },
      h('span', { class: 'transcript__who' },
        s.speaker ? userText('span', nameOf(s.speaker)) : null,
        timed && seekable
          ? h('button', {
            type: 'button', class: 'transcript__time transcript__seek',
            'aria-label': `Play from ${formatClock(s.start_ms)}`, data: { action: 'seek', ms: s.start_ms },
          }, `▶ ${formatClock(s.start_ms)}`)
          : timed ? h('span', { class: 'transcript__time' }, formatClock(s.start_ms)) : null,
        editable && editing !== i && !confirming
          ? h('button', { type: 'button', class: 'transcript__edit', 'aria-label': 'Edit this line', data: { action: 'segment-edit', index: i } }, '✎')
          : null),
      editing === i
        ? h('form', { class: 'stack', data: { action: 'segment-save', id: recordingId, index: i } },
          h('textarea', { name: 'text', rows: '3', dir: 'auto', 'aria-label': 'Line text' }, s.text),
          h('div', { class: 'row' },
            h('button', { type: 'submit', class: 'btn btn--primary' }, 'Save'),
            h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'segment-cancel' } }, 'Cancel')),
          cutCard && segments.length > 1
            ? h('div', { class: 'row transcript__cut' },
              i < segments.length - 1 ? cutButton(i, 'end', 'End the note here') : null,
              i > 0 ? cutButton(i, 'start', 'Start the note here') : null)
            : null)
        : textAroundGaps(s.text, gaps?.inside?.get(i)),
      confirming ? cutCard(i) : null)];
  }), (gaps?.after ?? []).map(gapLine));
}

function textAroundGaps(text, cuts) {
  if (!cuts?.length) return userText('p', text, { class: 'transcript__text' });
  const sorted = cuts.slice().sort((a, b) => a.at - b.at);
  const out = [];
  let from = 0;
  for (const { pause, at } of sorted) {
    if (at > from) out.push(userText('p', text.slice(from, at).trim(), { class: 'transcript__text' }));
    out.push(h('p', { class: 'transcript__gap' }, `${formatClock(pause.at_ms)} · ${pauseLabel(pause)}`));
    from = at;
  }
  out.push(userText('p', text.slice(from).trim(), { class: 'transcript__text' }));
  return out;
}

export function teachCard(offers) {
  if (!offers?.length) return null;
  return h('div', { class: 'card stack teach' },
    h('h2', { class: 'card__title' }, 'Teach Mullo?'),
    offers.map((o) => h('div', { class: 'teach__row' },
      h('p', { class: 'teach__text' }, 'When it hears ', userText('b', o.heard), ', write ', userText('b', o.meant)),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'teach-word', heard: o.heard, meant: o.meant } }, 'Teach'),
        h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'teach-dismiss', heard: o.heard, meant: o.meant } }, 'Not now')))),
    h('p', { class: 'muted small' }, 'It goes into Settings → Names & words, and every new transcript uses it.'));
}

export function speakerNamer(rec, labels, { open = false } = {}) {
  return h('details', { class: 'card speakers', open },
    h('summary', { data: { action: 'speakers-toggle', id: rec.id } }, 'Name the speakers'),
    h('div', { class: 'stack' },
      labels.map((label) => h('label', { class: 'field' },
        h('span', { class: 'field__label' }, label),
        h('input', {
          dir: 'auto', value: rec.speakers?.[label] ?? '', placeholder: 'Name',
          data: { action: 'speaker-name', on: 'change', id: rec.id, label },
        })))));
}

const inline = (text) => inlineParts(text).map((p) => (p.bold ? h('strong', null, p.text) : p.text));

export function answerRows(text, { cls = null, max = Infinity } = {}) {
  let left = max;
  let cut = false;
  const out = [];
  for (const b of answerBlocks(text)) {
    if (left <= 0) { cut = true; break; }
    if (b.kind === 'ul' || b.kind === 'ol') {
      const items = b.items.slice(0, left);
      if (items.length < b.items.length) cut = true;
      left -= items.length;
      out.push(h(b.kind, { class: 'answer-rows__list' }, items.map((t) => h('li', null, inline(t)))));
    } else {
      out.push(h('p', { class: b.kind === 'head' ? 'answer-rows__head' : 'answer-rows__p' }, b.kind === 'head' ? b.text : inline(b.text)));
      left -= 1;
    }
  }
  return h('div', { class: ['answer-rows', cls], dir: 'auto' }, out, cut ? h('p', { class: 'answer-rows__more muted', 'aria-hidden': 'true' }, '…') : null);
}
