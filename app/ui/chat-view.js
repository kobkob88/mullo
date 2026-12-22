import { h, userText } from './dom.js';
import { sendChat, applyChange, applyUpdate, applyNewTask, getThread, draftAsText, saveMessageAsNote, applyOffer, undoSavedNote, closeFromCard } from '../domain/chat.js';
import { answerRows } from './components.js';
import { calendarOn } from '../domain/google.js';
import { canSeePrivate } from '../core/auth.js';
import { shareText, copyText } from '../core/native.js';
import { mailtoLink } from '../domain/one-tap.js';
import { relativeDay, formatTime } from '../core/dates.js';
import { ctx } from './context.js';

const DRAFT_LABEL = { email: 'Email', message: 'Message', document: 'Document' };

let pending = null;
let error = null;
let retry = '';
let limited = false;
let scrollToReply = false;

export const isThinking = () => pending != null;
export const chatError = () => error;
export const chatLimited = () => error != null && limited;
export const retryText = () => retry;
export function clearChatError() { error = null; retry = ''; limited = false; }

export async function sendMessage(text, { note = null } = {}) {
  const q = String(text ?? '').trim();
  if (!q || pending != null) return false;
  pending = q;
  error = null;
  retry = '';
  ctx.refresh({ force: true });
  try {
    const result = await sendChat(q, { includeTranscripts: canSeePrivate('search'), note });
    if (result.ok) scrollToReply = !result.dropped;
    else { error = result.error; retry = q; limited = result.limit === true; }
  } catch (err) {
    error = `Could not answer: ${err?.message ?? err}`; retry = q; limited = false;
  } finally {
    pending = null;
    ctx.refresh({ force: true });
  }
  return true;
}

export async function saveAsNoteNow(text) {
  const q = String(text ?? '').trim();
  if (!q || pending != null) return false;
  pending = q;
  error = null;
  retry = '';
  ctx.refresh({ force: true });
  try {
    const result = await saveMessageAsNote(q);
    if (result.ok) scrollToReply = true;
    else { error = result.error; retry = q; limited = false; }
  } catch (err) {
    error = `Not saved: ${err?.message ?? err}`; retry = q; limited = false;
  } finally {
    pending = null;
    ctx.refresh({ force: true });
  }
  return true;
}

const hasBracket = (d) => /\[[^\]\n]+\]/.test(`${d.subject ?? ''} ${d.body}`);

function draftBox(d, index) {
  return h('div', { class: 'chat__draft stack' },
    h('span', { class: 'chat__draft-kind' }, DRAFT_LABEL[d.kind] ?? 'Draft'),
    d.subject ? userText('p', d.subject, { class: 'chat__draft-subject' }) : null,
    userText('p', d.body, { class: 'chat__draft-body' }),
    h('div', { class: 'row' },
      index > 0 && getThread().task
        ? h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'ask-draft-task', index } }, 'Use for the task')
        : null,
      d.kind === 'email'
        ? h('button', { type: 'button', class: 'btn', data: { action: 'ask-draft-mail', index } }, '✉️ Open in mail')
        : null,
      h('button', { type: 'button', class: 'btn', data: { action: 'ask-draft-share', index } }, 'Share'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'ask-draft-copy', index } }, 'Copy')),
    d.kind === 'document' ? h('p', { class: 'muted small' }, 'A copy to share or keep. The note itself is not changed.') : null,
    h('p', { class: 'muted small' }, `${hasBracket(d) ? 'Check names, dates and anything in [brackets] before sending.' : 'Check names and dates before sending.'} Ask for changes here: "shorter", "more formal".`));
}

export function changeWords(c) {
  const parts = [];
  if (c.due_date) parts.push(`${c.applied ? 'Moved' : 'Move'} to ${relativeDay(c.due_date)}`);
  if (c.remove_date) parts.push(c.applied ? 'Date removed' : 'Remove the date');
  if (c.status === 'done') parts.push(c.applied ? 'Marked done' : 'Mark done');
  if (c.status === 'cancelled' && c.repeats) parts.push(c.applied ? 'Skipped' : c.repeats === 'week' ? 'Skip this week' : 'Skip this one');
  else if (c.status === 'cancelled') parts.push(c.applied ? 'Cancelled' : 'Cancel it');
  if (c.status === 'open') parts.push(c.applied ? 'Reopened' : 'Reopen');
  return parts.join(', ');
}

function changesBox(m, index) {
  return h('div', { class: 'chat__changes stack' },
    m.changes.map((c, ci) => h('div', { class: 'chat__change' },
      h('div', { class: 'chat__change-text' },
        userText('span', c.label, { class: 'chat__change-label' }),
        h('span', { class: 'muted small' }, `${c.applied ? 'Was' : 'Now'}: ${c.from_due ? relativeDay(c.from_due) : 'no date'}`)),
      c.applied
        ? h('a', { class: 'chat__change-done small', href: '#/actions' }, `✓ ${changeWords(c)}`)
        : h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'ask-apply', index, change: ci } }, changeWords(c)))));
}

function updatesBox(m, index) {
  return h('div', { class: 'chat__changes stack' },
    m.updates.map((u, ui) => h('div', { class: 'chat__change' },
      h('div', { class: 'chat__change-text' },
        userText('span', u.text, { class: 'chat__change-label' }),
        userText('span', `${u.applied ? 'Added to' : 'Update for'}: ${u.title}`, { class: 'muted small' })),
      u.applied
        ? h('a', { class: 'chat__change-done small', href: `#/rec/${u.id}` }, '✓ Added')
        : h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'ask-add-update', index, update: ui } }, 'Add to note'))));
}

export const newTaskWhen = (t) => (t.due_date ? `${relativeDay(t.due_date)}${t.due_time ? ` at ${formatTime(t.due_time)}` : ''}` : 'No date');

function newTasksBox(m, index) {
  return h('div', { class: 'chat__changes stack' },
    m.newTasks.map((t, ti) => h('div', { class: 'chat__change' },
      h('div', { class: 'chat__change-text' },
        userText('span', t.label, { class: 'chat__change-label' }),
        h('span', { class: 'muted small' }, newTaskWhen(t)),
        userText('span', `${t.applied ? 'Added to' : 'Task for'}: ${t.title}`, { class: 'muted small' })),
      t.applied
        ? h('a', { class: 'chat__change-done small', href: '#/actions' },
          t.due_date && calendarOn() ? '✓ Added. It goes to your Google Calendar.' : '✓ Added')
        : h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'ask-add-task', index, task: ti } }, 'Add task'))));
}

const STAGE_WORDS = { reading: 'Mullo is reading it…', connecting: 'Connecting it to your notes…' };
const MAX_CARD_TASKS = 5;
const cardRow = (what, ...rest) => h('li', { class: 'chat__note-row' }, h('span', { class: 'chat__note-what' }, what), ...rest);
function noteBox(m, index, card) {
  const note = m.note;
  const head = h('span', { class: 'chat__draft-kind' }, note.undone ? 'Note removed' : 'New note');
  if (note.undone || card?.gone) {
    return h('div', { class: 'chat__draft chat__note stack' }, head,
      userText('p', note.text, { class: 'chat__note-said muted small' }),
      h('p', { class: 'muted small' }, note.undone ? 'Undone. Activity can bring it back.' : 'This note was deleted.'));
  }
  const rows = [];
  if (card?.follows) rows.push(cardRow('Follows', h('a', { href: `#/rec/${card.follows.id}` }, userText('span', card.follows.title || 'an earlier note'))));
  for (const t of (card?.tasks ?? []).slice(0, MAX_CARD_TASKS)) {
    rows.push(cardRow('To-do', userText('span', t.label), t.due_date ? h('span', { class: 'muted small' }, ` · ${relativeDay(t.due_date)}`) : null));
  }
  for (const t of card?.closed ?? []) rows.push(cardRow(t.status === 'cancelled' ? 'Cancelled' : 'Closed ✓', userText('span', t.label)));
  for (const t of card?.waiting ?? []) {
    rows.push(cardRow('Done?', userText('span', t.label, { class: 'chat__note-grow' }),
      h('button', { type: 'button', class: 'btn btn--primary btn--small', data: { action: 'ask-note-close', rec: card.id, proposal: t.proposal } }, 'Mark done')));
  }
  for (const text of card?.learned ?? []) rows.push(cardRow('Memory', userText('span', text)));
  if (card?.claude) {
    rows.push(cardRow('Claude', h('span', null, card.claude.answer ? 'Claude answered:' : card.claude.state === 'failed' ? 'Claude couldn’t do it' : 'Sent to your Claude')));
  }
  return h('div', { class: 'chat__draft chat__note stack' },
    head,
    card?.title && card.stage !== 'reading' ? userText('p', card.title, { class: 'chat__draft-subject' }) : null,
    userText('p', note.text, { class: 'chat__note-said muted small' }),
    card && card.stage !== 'done' ? h('p', { class: 'muted small', data: { say: STAGE_WORDS[card.stage] } }, STAGE_WORDS[card.stage]) : null,
    rows.length ? h('ul', { class: 'chat__note-rows' }, rows) : card?.stage === 'done' ? h('p', { class: 'muted small' }, 'Nothing to do in it.') : null,
    card?.claude?.answer ? answerRows(card.claude.answer, { cls: 'chat__note-answer small', max: 6 }) : null,
    h('div', { class: 'row' },
      h('a', { class: 'btn', href: `#/rec/${note.id}` }, 'Open note'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'ask-note-undo', index } }, 'Undo')));
}

function offerBox(m, index) {
  return h('div', { class: 'chat__changes stack' },
    h('div', { class: 'chat__change' },
      h('div', { class: 'chat__change-text' },
        userText('span', m.offer.text, { class: 'chat__change-label' }),
        h('span', { class: 'muted small' }, 'A new note: its to-dos, follow-ups and Claude requests come from it')),
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'ask-note-save', index } }, 'Save as note')));
}

function reply(m, index, recs, last, { sources: showSources = true, notes = null } = {}) {
  const sources = showSources ? (m.sources ?? []).map((id) => recs.get(id)).filter(Boolean) : [];
  return h('div', {
    class: ['chat__msg', 'chat__msg--ai', !m.found && !m.draft && !m.changes?.length && !m.updates?.length && !m.newTasks?.length && !m.note && !m.offer && 'answer--notfound'],
    data: last && scrollToReply ? { scrollHere: '' } : {},
  },
  last && scrollToReply
    ? h('p', { class: 'answer__text is-fresh', dir: 'auto' }, String(m.text ?? '').split(/(\s+)/).map((w) => (/^\s+$/.test(w) || !w ? w : h('span', { class: 'answer__w' }, w))))
    : userText('p', m.text, { class: 'answer__text' }),
  m.note ? noteBox(m, index, notes?.get(m.note.id) ?? null) : m.offer ? offerBox(m, index) : null,
  m.draft ? draftBox(m.draft, index) : null,
  m.updates?.length ? updatesBox(m, index) : null,
  m.newTasks?.length ? newTasksBox(m, index) : null,
  m.changes?.length ? changesBox(m, index) : null,
  sources.length
    ? h('div', { class: 'stack answer__sources' },
      h('span', { class: 'muted small' }, 'From'),
      sources.map((rec) => h('a', { class: 'answer__source', href: `#/rec/${rec.id}` },
        userText('span', rec.title), h('span', { class: 'muted small' }, ` · ${relativeDay(rec.local_date)}`))))
    : null);
}

export function chatBubbles(thread, recs, { from = 0, sources = true, notes = null, here = null } = {}) {
  const msgs = thread.messages;
  const out = [];
  for (let i = Math.max(0, from); i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === 'user' && m.note && m.note !== here) {
      out.push(h('p', { class: 'chat__asked-in muted small' }, 'Asked in ', userText('bdi', recs.get(m.note)?.title || m.noteTitle || 'a note')));
    }
    out.push(m.role === 'user'
      ? userText('p', m.text, { class: 'chat__msg chat__msg--me' })
      : reply(m, i, recs, i === msgs.length - 1, { sources, notes }));
  }
  if (pending != null) {
    out.push(userText('p', pending, { class: 'chat__msg chat__msg--me' }), h('p', { class: 'chat__msg chat__msg--ai muted chat__thinking' },
      h('span', { class: 'visually-hidden' }, 'Thinking…'),
      h('span', { class: 'think-dots', 'aria-hidden': 'true' }, h('span'), h('span'), h('span'))));
  }
  scrollToReply = false;
  return out;
}

const draftAt = (el) => getThread().messages[Number(el.dataset.index)]?.draft ?? null;

export const actions = {
  async 'ask-note-save'(el) {
    el.disabled = true;
    const res = await applyOffer(Number(el.dataset.index));
    if (!res.ok) ctx.toast(res.error, { error: true });
    ctx.refresh({ force: true });
  },
  async 'ask-note-undo'(el) {
    el.disabled = true;
    const res = await undoSavedNote(Number(el.dataset.index));
    if (!res.ok) ctx.toast(res.error, { error: true });
    else if (res.kept) ctx.toast(`Note removed. ${res.kept === 1 ? 'One task' : `${res.kept} tasks`} changed since, so left as it is.`);
    ctx.refresh({ force: true });
  },
  async 'ask-note-close'(el) {
    el.disabled = true;
    const res = await closeFromCard(el.dataset.rec, el.dataset.proposal);
    if (res?.ok === false) ctx.toast(res.error ?? 'Could not close it - try again.', { error: true });
    ctx.refresh({ force: true });
  },
  async 'ask-apply'(el) {
    el.disabled = true;
    const res = await applyChange(Number(el.dataset.index), Number(el.dataset.change));
    ctx.toast(res.ok ? `${changeWords(res.change)} - ${res.change.label}. Undo from Activity.` : res.error, { error: !res.ok });
    ctx.refresh({ force: true });
  },

  async 'ask-add-update'(el) {
    el.disabled = true;
    const res = await applyUpdate(Number(el.dataset.index), Number(el.dataset.update));
    if (!res.ok) ctx.toast(res.error, { error: true });
    ctx.refresh({ force: true });
  },

  async 'ask-add-task'(el) {
    el.disabled = true;
    const res = await applyNewTask(Number(el.dataset.index), Number(el.dataset.task));
    if (!res.ok) ctx.toast(res.error, { error: true });
    ctx.refresh({ force: true });
  },

  'ask-draft-mail'(el) {
    const d = draftAt(el);
    if (d) location.href = mailtoLink({ subject: d.subject ?? '', body: d.body ?? '' });
  },

  async 'ask-draft-share'(el) {
    const d = draftAt(el);
    if (!d) return;
    const result = await shareText(d.subject ?? 'Draft', draftAsText(d));
    if (result === 'copied') ctx.toast('Copied - paste it anywhere');
    else if (result === 'failed') ctx.toast('Sharing isn’t available here', { error: true });
  },

  async 'ask-draft-copy'(el) {
    const d = draftAt(el);
    if (!d) return;
    const copied = await copyText(draftAsText(d));
    ctx.toast(copied ? 'Copied - paste it anywhere' : 'Couldn’t copy here', { error: !copied });
  },
};
