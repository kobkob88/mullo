import { relativeDay } from '../core/dates.js';

const text = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const rowOf = (e) => e.after ?? e.before ?? {};
const before = (e) => e.before ?? {};
const after = (e) => e.after ?? {};
const changed = (e, k) => e.action === 'update' && e.before && e.after && k in e.after && JSON.stringify(e.before[k] ?? null) !== JSON.stringify(e.after[k] ?? null);

export function whoDid(e) {
  const r = text(e.reason);
  if (/^Mullo AI\b/.test(r) || /^extracted by\b/.test(r) || /^the request for Claude itself \(Mullo AI\)/.test(r)) return 'mullo';
  if (/^Claude:/.test(r) || /^added an update from Claude$/.test(r)) return 'claude';
  if (TECHNICAL.some((x) => x.test(r))) return 'mullo';
  if (/as Settings says/.test(r)) return 'mullo';
  return 'you';
}

const TECHNICAL = [
  /^processed \(/, /^made ready in the background$/, /^transcribed on this phone\b/, /^the .+ didn't finish$/,
  /^no speech heard\b/, /^too long for the free trial\b/, /^own key: /, /^the watch audio joined the note\b/,
  /^the transcript was already written when stopped$/, /^a long note - waits for the person's OK\b/, /^extracted by\b/,
  /^request (sent|done|failed|working|waiting|queued|running|cancelled)\b/,
];
export const isTechnical = (e) => {
  const r = text(e.reason);
  if (TECHNICAL.some((x) => x.test(r))) return true;
  if (e.table === 'transcripts' && !/by hand/.test(r) && !changed(e, 'cut')) return true;
  if (e.table === 'audio_files' && !/free space|as Settings says/.test(r)) return true;
  return false;
};

const ACTOR = { you: 'You', mullo: 'Mullo AI', claude: 'Claude' };
const quoteOf = (r) => (/^taught Mullo: "(.*)"$/.exec(r) ?? [])[1] ?? null;
const fixOf = (r) => /^fixed "(.*)" to "(.*)"$/.exec(r);
const dayWord = (d, today) => (d ? relativeDay(d, today) : 'no date');
const whenWord = (row, today) => [dayWord(row.due_date, today), row.due_time].filter(Boolean).join(' ');

export function describe(e, { today } = {}) {
  const who = whoDid(e);
  const by = ACTOR[who];
  const r = text(e.reason);
  const row = rowOf(e);
  const base = { who, technical: isTechnical(e), label: text(row.title ?? row.label) || null, from: null, to: null, where: null };
  const out = (icon, title, extra = {}) => ({ ...base, icon, title, ...extra });

  if (/^(restored|reverted) \(activity /.test(r)) return out('undo', `${by} undid a change`);

  if (e.table === 'action_items') {
    if (e.action === 'insert') return out('plus', who === 'mullo' ? 'Mullo AI found a task' : r === 'added from Ask' ? 'You added a task from Ask' : `${by} added a task`);
    if (e.action === 'delete') return out('trash', `${by} deleted a task`);
    if (changed(e, 'status')) {
      const s = after(e).status;
      if (s === 'done') return out('check', r === 'done from the reminder' ? `${by} completed a task from its reminder` : `${by} completed a task`,
        { where: /^Mullo AI: answered in (.+)$/.exec(r)?.[1] ?? null });
      if (s === 'cancelled') return out('x', `${by} cancelled a task`);
      if (before(e).status === 'done' || before(e).status === 'cancelled') return out('undo', `${by} reopened a task`);
      if (changed(e, 'due_date')) return out('check', `${by} completed a repeating task`, { from: dayWord(before(e).due_date, today), to: dayWord(after(e).due_date, today) });
    }
    if (changed(e, 'due_date') || changed(e, 'due_time')) {
      if (!after(e).due_date) return out('calendar', `${by} removed a task's date`, { from: whenWord(before(e), today) });
      return out('calendar', `${by} rescheduled a task`, { from: before(e).due_date ? whenWord(before(e), today) : 'no date', to: whenWord(after(e), today) });
    }
    if (changed(e, 'label')) return out('pencil', `${by} renamed a task`, { label: null, from: text(before(e).label), to: text(after(e).label) });
    if (changed(e, 'folder_id')) return out('tag', after(e).folder_id ? `${by} moved a task to a tag` : `${by} took a task out of its tag`);
    if (changed(e, 'type')) return out('pencil', `${by} changed what kind of task it is`);
    if (/draft/.test(r)) return out('pencil', `${by} edited a task's draft`);
    return out('pencil', `${by} changed a task`);
  }

  if (e.table === 'recordings') {
    if (e.action === 'insert') return out('note', `${by} added a note`);
    if (e.action === 'delete') return out('trash', r === 'deleted on your watch' ? 'You deleted a note on your watch' : /^joined /.test(r) ? `${by} joined a note into another` : `${by} deleted a note`);
    const q = quoteOf(r);
    if (q !== null) return out('learn', 'Mullo learned from you', { to: `"${q}"` });
    const fix = fixOf(r);
    if (fix) return out('learn', `${by} fixed a word`, { from: `"${fix[1]}"`, to: `"${fix[2]}"` });
    if (base.technical) return out('gear', /^made ready in the background$/.test(r) ? 'Note made ready in the background' : /^processed \(/.test(r) ? 'Note summarised' : 'Note made ready', { who: 'system' });
    if (r === 'renamed' || changed(e, 'title')) return out('pencil', `${by} renamed a note`, { label: null, from: text(before(e).title) || null, to: text(after(e).title ?? row.title) });
    if (/^joined \d+ notes$/.test(r)) return out('link', `${by} joined ${r.replace(/^joined /, '')}`);
    if (/^named /.test(r)) return out('pencil', `${by} named a speaker`, { to: r.replace(/^named /, '') });
    if (/^(ended|started) the note/.test(r)) return out('scissors', `${by} trimmed a note`);
    if (/^tag(ged| removed| put back)/.test(r) || changed(e, 'folder_id')) return out('tag', after(e).folder_id ? `${by} tagged a note` : `${by} took a note out of its tag`);
    if (/update/.test(r)) return out('note', /removed/.test(r) ? `${by} removed an update` : `${by} added an update`);
    if (/^re-transcribed/.test(r)) return out('note', `${by} transcribed a note again`);
    if (r === 'summarize this one') return out('note', `${by} asked for a summary`);
    if (r === 'transcript only (no AI)') return out('note', `${by} kept a note as transcript only`);
    if (who === 'mullo') return out('spark', 'Mullo AI updated a note');
    return out('pencil', `${by} changed a note`);
  }

  if (e.table === 'transcripts') {
    if (changed(e, 'cut')) return out('scissors', `${by} cut a note`, { label: null });
    if (/by hand/.test(r)) return out('pencil', `${by} fixed a line of a transcript`, { label: null });
    return out('gear', 'Transcript written', { label: null, who: 'system' });
  }
  if (e.table === 'folders') {
    if (e.action === 'insert') return out('tag', `${by} made a tag`);
    if (e.action === 'delete') return out('trash', `${by} deleted a tag`);
    if (r === 'renamed') return out('tag', `${by} renamed a tag`, { label: text(after(e).label), from: text(before(e).label) || null });
    return out('tag', `${by} changed a tag`);
  }
  if (e.table === 'audio_files') {
    if (/free space|as Settings says/.test(r)) return out('trash', 'Audio removed to free space', { label: null, to: 'the words stay' });
    return out('gear', 'Audio saved', { label: null, who: 'system' });
  }
  if (e.table === 'agent_requests') {
    if (/applied Claude's changes/.test(r)) return out('spark', 'You applied Claude\'s changes', { label: null });
    if (/undid Claude's changes/.test(r)) return out('undo', 'You undid Claude\'s changes', { label: null });
    if (/declined a change from Claude/.test(r)) return out('x', 'You declined a change from Claude', { label: null });
    if (/saved Claude's answer/.test(r)) return out('note', 'You saved Claude\'s answer', { label: null });
    if (/dismissed Claude's answer/.test(r)) return out('x', 'You dismissed Claude\'s answer', { label: null });
    if (/filed a request/.test(r)) return out('spark', 'Mullo AI asked Claude for help', { label: null, who: 'mullo' });
    return out('spark', 'A request for Claude changed', { label: null });
  }
  return out('pencil', `${by} changed something`);
}

export const GROUP_WITHIN = 2 * 60_000;
export function groupAutomatic(entries, { within = GROUP_WITHIN } = {}) {
  const out = [];
  for (const e of entries) {
    const who = whoDid(e);
    const auto = who === 'mullo' || who === 'claude';
    const last = out.at(-1);
    const head = last?.group?.[0] ?? last?.entry;
    if (auto && head && whoDid(head) === who && Math.abs(Date.parse(head.at) - Date.parse(e.at)) <= within) {
      if (last.group) last.group.push(e);
      else out[out.length - 1] = { group: [last.entry, e], who };
      continue;
    }
    out.push({ entry: e });
  }
  return out;
}

export function describeGroup(group, { today } = {}) {
  const who = whoDid(group[0]);
  const all = group.map((e) => describe(e, { today }));
  const labels = [...new Set(all.map((d) => d.label).filter(Boolean))];
  const closed = all.filter((d) => /completed a task/.test(d.title)).length;
  const lead = closed === group.length ? `completed ${closed} tasks` : `made ${group.length} changes`;
  return { who, icon: 'spark', title: `${ACTOR[who]} ${lead}`, label: labels.length === 1 ? labels[0] : null, rows: all };
}

export function whenLine(at, { today, time } = {}) {
  const d = new Date(at);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${relativeDay(day, today)} · ${time ? time(at) : d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}
