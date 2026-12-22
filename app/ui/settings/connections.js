import { openLayer, closeLayer } from '../back-layer.js';
import { h, userText } from '../dom.js';
import { ctx } from '../context.js';
import { inAndroidApp, copyText, askToUseServer, askToUseMulloServer, finishServerChange, inPhoneApp, remindersOnPhone, storeKind } from '../../core/native.js';
import { account, mulloAccount, deviceSessionStore, mulloSessionStore } from '../../core/account.js';
import { checkServer, keepBrowserServer, dropBrowserServer } from '../../core/own-server.js';
import { connectedApps as appsOfAccount, forgetConnectedApps } from '../../core/connected-apps.js';
import { status as cloudStatus, compareCounts, SCHEMA_STEP } from '../../core/cloud-sync.js';
import { timeOfDay } from '../../core/dates.js';
import { googleAvailable, googleOn, googleStatus, connectGoogle, disconnectGoogle, syncGoogle, lastGoogleSync } from '../../domain/google.js';
import { parseRoute } from '../router.js';
import { mark, take } from '../motion.js';
import { answer, askAgain, group, rowInner, subpage, openOutside, busy, mulloServer } from './kit.js';

export let connectConfirm = null;

const connectedApps = () => appsOfAccount().catch((err) => ({ problem: err.message }));

function appRow(app) {
  const since = app.at ? `Connected ${new Date(app.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}` : 'Connected';
  return h('div', { class: 'set-row' },
    h('span', { class: 'set-row__icon', 'aria-hidden': 'true' }, '🤖'),
    h('span', { class: 'set-row__text' }, userText('span', app.name, { class: 'set-row__title' }), h('span', { class: 'set-row__sub' }, since)),
    connectConfirm === app.id
      ? h('span', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--small btn--danger', data: { action: 'connect-remove', id: app.id } }, 'Disconnect'),
        h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'connect-cancel' } }, 'Keep'))
      : h('button', { type: 'button', class: 'btn btn--small', data: { action: 'connect-ask', id: app.id } }, 'Disconnect'));
}

export function yourAiCard() {
  const server = mulloServer();
  const user = account().user();
  const head = [
    h('h2', { class: 'card__title' }, 'Claude, ChatGPT and other AI apps'),
    h('p', { class: 'small' }, 'Ask your own AI about your notes. It can read them, not change them or hear your audio.'),
  ];
  if (!server) return h('div', { class: 'card stack' }, head, h('p', { class: 'muted small' }, 'This works through Mullo\'s own server, which this copy of Mullo doesn\'t use.'));
  if (!user) {
    return h('div', { class: 'card stack' }, head,
      h('p', { class: 'muted small' }, 'Sign in first: your AI reads the notes in your Mullo account.'),
      h('a', { class: 'btn btn--primary', href: '#/settings/account' }, 'Sign in'));
  }
  const apps = answer('apps', connectedApps).value ?? {};
  return h('div', { class: 'card stack' }, head,
    cloudStatus().state !== 'mine'
      ? h('p', { class: 'notice' }, 'Your AI reads the copy in your account, and this phone isn\'t syncing yet. See ', h('a', { href: '#/settings/account' }, 'Account'), '.')
      : null,
    h('span', { class: 'field__label' }, 'The address to give it'),
    h('input', { class: 'connect__address', readonly: true, value: `${server}/mcp`, 'aria-label': 'Mullo MCP address' }),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'connect-copy' } }, 'Copy address'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'connect-howto' } }, 'How to connect')),
    apps.off ? h('p', { class: 'muted small' }, 'Connecting AI apps is being switched on. The address works as soon as it is.') : null,
    apps.problem ? h('p', { class: 'notice notice--alert' }, apps.problem) : null,
    apps.list?.length
      ? h('section', { class: 'set-group' }, h('h3', { class: 'set-group__title' }, 'Connected'), h('div', { class: 'set-list' }, apps.list.map(appRow)))
      : apps.list ? h('p', { class: 'muted small' }, 'No apps connected yet.') : null);
}

export const keyView = { fresh: null, confirm: null };

function keyRow(k) {
  const day = (s) => new Date(s * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const sub = !k.working ? 'Turned off (its access was disconnected)'
    : `Made ${day(k.createdAt)}${k.lastUsedAt ? ` · last used ${day(k.lastUsedAt)}` : ' · not used yet'}`;
  return h('div', { class: 'set-row' },
    h('span', { class: 'set-row__icon', 'aria-hidden': 'true' }, '🔑'),
    h('span', { class: 'set-row__text' }, userText('span', k.name, { class: 'set-row__title' }), h('span', { class: 'set-row__sub' }, sub)),
    keyView.confirm === k.id
      ? h('span', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--small btn--danger', data: { action: 'key-revoke', id: k.id } }, 'Revoke'),
        h('button', { type: 'button', class: 'btn btn--small btn--ghost', data: { action: 'key-cancel' } }, 'Keep'))
      : h('button', { type: 'button', class: 'btn btn--small', data: { action: 'key-ask', id: k.id } }, 'Revoke'));
}

export function apiKeysCard() {
  const server = mulloServer();
  if (!server || !account().user()) return null;
  const asked = answer('keys', async () => (await mulloAccount().server(server, '/api/keys')).keys);
  const list = asked.value ?? null;
  const problem = asked.error?.message ?? null;
  return h('div', { class: 'card stack' },
    h('h2', { class: 'card__title' }, 'API keys'),
    h('p', { class: 'small' }, 'For your own scripts and automations (n8n, Zapier, Make) and AI tools that take a key. A key reads your notes; it can\'t change anything.'),
    keyView.fresh
      ? h('div', { class: 'notice stack' },
        h('p', null, `Your new key "${keyView.fresh.name}". Copy it now: it is shown only once.`),
        h('input', { class: 'connect__address', readonly: true, value: keyView.fresh.key, 'aria-label': 'Your new API key' }),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'key-copy' } }, 'Copy key'),
          h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'key-done' } }, 'Done')),
        h('p', { class: 'muted small' }, `Send it as a bearer token in the Authorization header, to ${server}/v1/recordings, /v1/recordings/<id> and /v1/tasks, or to ${server}/mcp.`))
      : null,
    problem ? h('p', { class: /switched on/.test(problem) ? 'muted small' : 'notice notice--alert' }, problem) : null,
    list?.length ? h('div', { class: 'set-list' }, list.map(keyRow)) : null,
    list ? h('form', { class: 'row', data: { action: 'key-new' } },
      h('input', { name: 'name', maxlength: '40', placeholder: 'What it\'s for, e.g. n8n', 'aria-label': 'Key name' }),
      h('button', { type: 'submit', class: 'btn' }, 'New key')) : null);
}

export const serverView = { counts: null, pending: null, back: false };
const TABLE_LABEL = { folders: 'Tags', recordings: 'Recordings', audio_files: 'Audio files', transcripts: 'Transcripts', action_items: 'Tasks', activity: 'History entries' };

export function hostOf(u) { try { return new URL(u).host; } catch { return u ?? ''; } }

export async function leaveMulloServer() {
  try {
    await account().endAllAccess(mulloServer(), { keepThisDevice: true });
    finishServerChange(true);
  } catch (err) {
    finishServerChange(false);
    ctx.toast(`Your server wasn't changed: ${err.message}`, { error: true });
  }
}

function serverConfirm() {
  return h('div', { class: 'notice stack' },
    h('p', null, 'Use your own server? ', userText('strong', hostOf(serverView.pending.url))),
    h('p', { class: 'small' }, 'On Mullo\'s server, every connected app (Claude, ChatGPT...) and API key is disconnected, and you\'re signed out on your other devices. Here you stay signed in to Mullo for the AI only: your plan or your own AI key keep working through it. Then sign in on your server: it\'s a new account there. The notes on this device stay and are copied there once you sign in.'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'server-confirm' } }, 'Use it'),
      h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'server-cancel' } }, 'Cancel')));
}

export function serverCard() {
  const own = Boolean(ctx.config?.ownServer);
  const setupUrl = mulloServer() ? `${mulloServer()}/setup` : null;
  if (!own) {
    return h('div', { class: 'card stack' },
      h('h2', { class: 'card__title' }, 'Your own server'),
      h('p', { class: 'small' }, 'Your notes are copied to Mullo\'s server. You can keep them on your own Supabase project instead; the notes on this device stay either way.'),
      serverView.pending ? serverConfirm()
        : h('form', { class: 'stack', data: { action: 'server-use' } },
          h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Project URL'),
            h('input', { name: 'url', type: 'url', inputmode: 'url', autocomplete: 'off', placeholder: 'https://… (Project Settings, API)' })),
          h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Publishable key'),
            h('input', { name: 'key', autocomplete: 'off', placeholder: 'The publishable key, never the secret one' })),
          h('button', { type: 'submit', class: 'btn' }, 'Use my server')),
      inAndroidApp() ? null : h('p', { class: 'muted small' }, storeKind() === 'apple' ? 'Here: a project on Supabase\'s own hosting.'
        : 'In a browser: a project on Supabase\'s own hosting. A self-hosted server works in the Android app.'),
      setupUrl ? h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'server-setup', from: '0' } }, 'How to set one up') : null,
      h('p', { class: 'muted small' }, 'Connected AI apps and API keys work on Mullo\'s server only. The AI keeps working on your own server: you stay signed in to Mullo for it, with your plan, a Mullo Pro key or your own AI key.'));
  }
  const asked = answer('schema', () => account().schemaVersion());
  const version = asked.value ?? null;
  let state;
  if (!asked.done) state = h('p', { class: 'muted small' }, 'Checking your server…');
  else if (version === null) state = h('p', { class: 'notice notice--alert' }, 'Mullo couldn\'t reach your server. Check the address, or try again with signal.');
  else if (version < SCHEMA_STEP) {
    state = h('div', { class: 'notice stack' },
      h('p', null, version === 0 ? 'Your server doesn\'t have Mullo\'s tables yet.' : `Your server is at setup step ${version}; this Mullo needs step ${SCHEMA_STEP}.`),
      h('p', { class: 'small' }, 'Run the SQL in your project\'s SQL editor, then come back. Mullo never changes your server\'s tables itself.'),
      setupUrl ? h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'server-setup', from: String(version) } }, 'Open the setup SQL') : null);
  } else state = h('p', { class: 'small account__ok' }, 'Ready: it has everything this Mullo needs.');
  const counts = serverView.counts;
  const moved = counts && counts.every((c) => c.there !== null && c.there >= c.here);
  return h('div', { class: 'card stack' },
    h('h2', { class: 'card__title' }, 'Your own server'),
    h('p', null, 'Your notes are copied to ', userText('strong', hostOf(ctx.config.supabaseUrl)), '.'),
    state,
    cloudStatus().state === 'mine'
      ? [
        h('button', { type: 'button', class: 'btn', data: { action: 'server-count' } }, 'Check the move'),
        counts ? h('div', { class: 'set-list' }, counts.map((c) => h('div', { class: 'set-row' },
          h('span', { class: 'set-row__text' }, h('span', { class: 'set-row__title' }, TABLE_LABEL[c.table] ?? c.table),
            h('span', { class: 'set-row__sub' }, `${c.here} on this device · ${c.there ?? '?'} on your server`)),
          h('span', { 'aria-hidden': 'true' }, c.there !== null && c.there >= c.here ? '✓' : '…')))) : null,
        counts ? h('p', { class: moved ? 'small account__ok' : 'muted small' }, moved ? 'Moved: everything on this device is on your server.' : 'Not all there yet. Copying carries on in the background; check again in a while.') : null,
      ]
      : h('p', { class: 'muted small' }, account().user() ? 'Starting to copy everything on this device here (Settings, Account shows how it goes).' : 'Next: sign in here (Settings, Account). Everything on this device then moves here by itself.'),
    serverView.back
      ? h('div', { class: 'notice stack' },
        h('p', null, mulloAccount().user()
          ? 'Back to Mullo\'s server? You\'ll be signed out of your own server here; your Mullo sign-in carries on as your account. The notes on this device stay.'
          : 'Back to Mullo\'s server? You\'ll be signed out here. Sign in again with your Mullo account. The notes on this device stay.'),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn btn--primary', data: { action: 'server-back-confirm' } }, 'Use Mullo\'s server'),
          h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'server-cancel' } }, 'Cancel')))
      : h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'server-mullo' } }, 'Back to Mullo\'s server'));
}

const connRow = (icon, title, sub, end) => h('div', { class: 'set-row conn-row' }, rowInner(icon, title, sub), end);
const connChip = (label, kind) => h('span', { class: `conn-chip${kind ? ` conn-chip--${kind}` : ''}` }, label);
export let connSheet = null;
function shutConn() { connSheet = null; ctx.refresh({ force: true }); }
const AI_APPS = {
  claude: {
    name: 'Claude', go: 'claude', docs: 'mcp-claude', open: 'Open Claude\'s connectors',
    listed: 'In Claude, open Plugins (Settings > Connectors on older apps) and search "Mullo". Pick our official plugin, "By LizAI Studios", listed in Claude\'s own directory. Tap Connect, then sign in to Mullo and Approve. It then works on the web, the desktop app and the Claude phone app.',
    steps: 'In Claude on the web or desktop: Settings, Connectors, Add custom connector. Paste the name and the address, tap Connect, then sign in to Mullo and Approve.',
  },
  chatgpt: {
    name: 'ChatGPT', go: 'chatgpt', docs: 'mcp-chatgpt',
    steps: 'In ChatGPT on the web: Settings, Apps and Connectors, turn on Developer mode (Advanced settings), then Create. Paste the name and the address, choose OAuth, then sign in to Mullo and Approve.',
  },
};
const connectBtn = (app) => h('button', { type: 'button', class: 'conn-chip conn-chip--action', data: { action: 'conn-sheet', app } }, 'Connect');

function connSheetView() {
  const app = AI_APPS[connSheet];
  const server = mulloServer();
  if (!app || !server) return null;
  const field = (label, value, what) => h('div', { class: 'conn-sheet__field' },
    h('span', { class: 'conn-sheet__text' },
      h('span', { class: 'conn-sheet__label' }, label),
      h('span', { class: 'conn-sheet__value' }, value)),
    h('button', { type: 'button', class: 'btn btn--small', data: { action: 'conn-copy', what } }, 'Copy'));
  const user = account().user();
  const entering = take('conn-sheet');
  return [
    h('button', { type: 'button', class: ['conn-sheet-backdrop', entering && 'is-entering'], 'aria-label': 'Close', data: { action: 'conn-sheet-close' } }),
    h('div', { class: ['conn-sheet', 'stack', entering && 'is-entering'], role: 'dialog', 'aria-modal': 'true', 'aria-label': `Connect ${app.name}` },
      h('div', { class: 'row conn-sheet__head' },
        h('h2', { class: 'conn-sheet__title' }, `Connect ${app.name}`),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', data: { action: 'conn-sheet-close' } }, '✕')),
      h('p', { class: 'small' }, `${app.name} can search and read your notes, and suggest changes or answers that wait for your OK in Mullo. It never hears your audio.`),
      !user
        ? h('p', { class: 'notice' }, `Sign in to Mullo first (`, h('a', { href: '#/settings/account' }, 'Account'), `): ${app.name} reads the notes in your Mullo account.`)
        : cloudStatus().state !== 'mine'
          ? h('p', { class: 'notice' }, `${app.name} reads the copy in your account, and this device isn't syncing yet. See `, h('a', { href: '#/settings/account' }, 'Account'), '.')
          : null,
      ...(app.listed ? [
        h('p', null, app.listed),
        h('button', { type: 'button', class: 'btn btn--primary conn-sheet__open', data: { action: 'conn-open' } }, app.open ?? `Open ${app.name}`),
        h('h3', { class: 'small conn-sheet__byhand' }, 'Or add it yourself'),
      ] : []),
      h('div', { class: 'conn-sheet__fields' },
        field('Name', 'Mullo', 'name'),
        field('Remote MCP server URL', `${server}/mcp`, 'url')),
      h('p', { class: 'muted small' }, app.steps),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'conn-docs' } }, 'Step by step')),
      app.listed ? null : h('button', { type: 'button', class: 'btn btn--primary conn-sheet__open', data: { action: 'conn-open' } }, `Open ${app.name}`)),
  ];
}

export function claudeRequestsPage() {
  return subpage('Claude answers your requests', h('p', null, 'This part of Mullo is not in the public copy.'));
}

export async function connectionsPage() {
  const aiApps = mulloServer() && !ctx.config?.ownServer;
  return subpage('Connections',
    aiApps ? group('AI apps',
      connRow('✳️', 'Claude', 'Ask Claude about your notes, in its own chat', connectBtn('claude')),
      connRow('💬', 'ChatGPT', 'Ask ChatGPT about your notes, in its own chat', connectBtn('chatgpt')),
      connRow('🛠️', 'Other AI apps and API keys', 'Cursor, Claude Code, your own scripts; what\'s connected', h('a', { class: 'conn-chip conn-chip--action', href: '#/settings/developers' }, 'Developers'))) : null,
    group('Calendar and tasks',
      connRow('📅', 'Your phone\'s calendar', 'Tap 📅 on a task: it opens filled in, on its date', connChip('Built in')),
      connRow('🗓️', 'Google Calendar', 'Tasks with a date, in a calendar called Mullo', googleChip()),
      connRow('✅', 'Google Tasks', 'Open tasks, in a list called Mullo', tasksChip())),
    group('Notes and documents',
      connRow('📤', 'Any notes app', 'Notion, Google Docs, Keep: open a recording, tap Share', connChip('Built in')),
      connRow('📝', 'Notion', 'Every note, kept in sync', connChip('Coming soon', 'soon')),
      connRow('📁', 'Google Drive', 'Every note, kept in sync', connChip('Coming soon', 'soon'))),
    connSheetView());
}

const partOn = (part) => {
  const s = answer('google', googleStatus).value;
  return s ? Boolean(s.connected && !s.gone && s[part]) : googleOn();
};
const googleChip = () => (googleAvailable()
  ? h('a', { class: 'conn-chip conn-chip--action', href: '#/settings/google-calendar' }, partOn('calendar') ? 'On' : 'Set up')
  : connChip('Coming soon', 'soon'));
const tasksChip = () => (googleAvailable() && answer('google', googleStatus).value?.tasksReady
  ? h('a', { class: 'conn-chip conn-chip--action', href: '#/settings/google-tasks' }, partOn('tasks') ? 'On' : 'Set up')
  : connChip('Coming soon', 'soon'));

export const googleView = { busy: false, confirmOff: false, waiting: false };

export function focused() {
  if (parseRoute(location.hash).params.section === 'subscription') { askAgain('store-products', 'me'); ctx.refresh(); }
  if (googleView.waiting) { askAgain('google'); ctx.refresh(); }
  else if (remindersOnPhone() && ['settings', 'actions'].includes(parseRoute(location.hash).screen)) ctx.refresh();
}

function googleSentLine(last) {
  if (!last) return null;
  if (last.error) return h('p', { class: 'notice notice--alert' }, last.error);
  const n = last.sent;
  return h('p', { class: 'muted small' }, `Last sent at ${timeOfDay(last.at)}: ${n ? `${n} ${n === 1 ? 'change' : 'changes'}` : 'nothing new'}.`);
}

export function googlePage(only = null) {
  const withTasks = Boolean(answer('google', googleStatus).value?.tasksReady);
  const title = only === 'calendar' ? 'Google Calendar' : only === 'tasks' ? 'Google Tasks'
    : withTasks ? 'Google Calendar and Tasks' : 'Google Calendar';
  if (!googleAvailable()) {
    return subpage(title, h('p', { class: 'muted' }, 'This works with Mullo\'s own server. On your own server, tap 📅 on a task to add it to your phone\'s calendar.'));
  }
  if (!account().user()) {
    return subpage(title, h('p', null, 'Sign in first (Settings, Account). Then every device you sign in on sends its tasks.'));
  }
  const asked = answer('google', googleStatus);
  const s = asked.value;
  if (s?.connected) googleView.waiting = false;
  const problem = asked.error?.message ?? null;
  const PARTS = [
    { key: 'calendar', icon: '🗓️', name: 'Google Calendar', sub: 'A task with a date becomes an all-day event on that day, in a calendar called Mullo.', made: 'calendar' },
    withTasks ? { key: 'tasks', icon: '✅', name: 'Google Tasks', sub: 'Every open task goes to a list called Mullo. Ticked done in Mullo, it\'s ticked there too.', made: 'list' } : null,
  ].filter((p) => p && (!only || p.key === only));
  if (only === 'tasks' && !withTasks && asked.value) return subpage(title, h('p', { class: 'muted' }, 'Coming soon: Google Tasks isn\'t switched on on Mullo\'s server yet.'));
  const isOn = (p) => Boolean(s?.connected && !s.gone && s[p.key]);
  const partBlock = (p) => {
    const btn = (label, action, cls) => {
      const mine = googleView.busy === `${action}:${p.key}`;
      return h('button', { type: 'button', class: `btn ${cls}`, disabled: mine, data: { action, what: p.key } },
        mine && action === 'google-connect' ? 'Opening Google…' : label);
    };
    const end = googleView.confirmOff === p.key
      ? h('div', { class: 'notice stack' },
        h('p', null, `Turn off ${p.name}? Mullo stops sending tasks there. The Mullo ${p.made} stays in your Google account.`),
        h('div', { class: 'row' }, btn('Turn off', 'google-off-confirm', 'btn--primary'), btn('Cancel', 'google-off-cancel', 'btn--ghost')))
      : h('div', { class: 'row' }, isOn(p)
        ? btn('Turn off', 'google-off', 'btn--ghost')
        : btn(s?.gone && s[p.key] ? 'Connect again' : `Connect ${p.name}`, 'google-connect', 'btn--primary'));
    return h('div', { class: 'stack' }, h('div', { class: 'set-list' }, connRow(p.icon, p.name, p.sub, isOn(p) ? connChip('On') : null)), end);
  };
  let body;
  if (!s) body = problem ? h('p', { class: 'notice notice--alert' }, problem) : h('p', { class: 'muted' }, 'Checking…');
  else if (!s.ready) body = h('p', { class: 'muted' }, 'Coming soon: Google isn\'t switched on on Mullo\'s server yet.');
  else {
    const anyOn = PARTS.some(isOn);
    const listWords = 'only changes the list it makes; it reads your other lists\' names just to find it';
    const where = only === 'calendar' ? 'can only touch the calendar it makes' : only === 'tasks' ? listWords
      : withTasks ? `can only touch the calendar it makes, and ${listWords}` : 'can only touch the calendar it makes';
    body = [
      s.gone
        ? h('p', { class: 'notice notice--alert' }, 'Google stopped letting Mullo in (the access was removed, or the password changed). Connect again below.')
        : h('p', null, anyOn ? 'New and changed tasks go to Google by themselves.'
          : only ? `Mullo sends your tasks to ${PARTS[0]?.name ?? 'Google'} by itself:` : 'Mullo sends your tasks to your Google account by itself. Connect one or both:'),
      ...PARTS.map(partBlock),
      h('p', { class: 'muted small' }, `Mullo ${where}. It sends; changes you make in Google don't come back to Mullo. Tasks finished before you connect aren't sent.${!only && !withTasks ? ' Google Tasks is coming soon.' : ''}`),
      inPhoneApp() && !anyOn ? h('p', { class: 'muted small' }, 'Google opens in your browser. When it says connected, come back to Mullo.') : null,
      anyOn ? googleSentLine(lastGoogleSync()) : null,
      anyOn ? h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', disabled: googleView.busy === 'google-sync', data: { action: 'google-sync' } }, 'Send now')) : null,
    ];
  }
  return subpage(title, h('div', { class: 'card stack' }, body));
}

export const actions = {
  async 'connect-copy'() {
    const server = mulloServer();
    if (server && await copyText(`${server}/mcp`)) ctx.toast('Address copied');
  },
  'conn-sheet'(el) { connSheet = AI_APPS[el.dataset.app] ? el.dataset.app : null; mark('conn-sheet'); if (connSheet) openLayer(shutConn); ctx.refresh({ force: true }); },
  'conn-sheet-close'() { connSheet = null; closeLayer(shutConn); ctx.refresh({ force: true }); },
  async 'conn-copy'(el) {
    const server = mulloServer();
    const text = el.dataset.what === 'name' ? 'Mullo' : server && `${server}/mcp`;
    if (text && await copyText(text)) ctx.toast(el.dataset.what === 'name' ? 'Name copied' : 'Address copied');
  },
  'conn-open'() {
    const app = AI_APPS[connSheet];
    const server = mulloServer();
    if (app && server) openOutside(`${server}/go/${app.go}`);
  },
  'conn-docs'() {
    const app = AI_APPS[connSheet];
    const server = mulloServer();
    if (app && server) openOutside(`${server}/docs/${app.docs}?from=app`);
  },
  'connect-howto'() {
    const server = mulloServer();
    if (server) openOutside(`${server}/connect`);
  },
  'key-new'(form) {
    return busy(form, async () => {
      const server = mulloServer();
      const { authorizationId } = await mulloAccount().server(server, '/api/keys/start', { name: form.elements.name.value });
      const redirectUrl = await account().approve(authorizationId);
      keyView.fresh = await mulloAccount().server(server, '/api/keys/finish', { redirectUrl });
      askAgain('keys', 'apps');
      ctx.refresh({ force: true });
    });
  },
  async 'key-copy'() {
    if (keyView.fresh && await copyText(keyView.fresh.key)) ctx.toast('Key copied');
  },
  'key-done'() { keyView.fresh = null; ctx.refresh({ force: true }); },

  async 'google-connect'(el) {
    if (googleView.busy) return;
    googleView.busy = `google-connect:${el.dataset.what}`;
    ctx.refresh({ force: true });
    try {
      const outside = inPhoneApp();
      const url = await connectGoogle(outside ? 'app' : 'web', el.dataset.what);
      if (outside) { googleView.waiting = true; openOutside(url); } else location.assign(url);
    } catch (err) {
      ctx.toast(err.message, { error: true });
    } finally {
      googleView.busy = false;
      ctx.refresh({ force: true });
    }
  },
  async 'google-sync'() {
    if (googleView.busy) return;
    googleView.busy = 'google-sync';
    ctx.refresh({ force: true });
    try {
      const last = await syncGoogle();
      if (last?.offline) ctx.toast('No connection. Mullo sends them when there\'s signal.');
      else if (last && !last.error) ctx.toast(last.sent ? 'Sent to Google' : 'Google already has everything');
      if (last?.gone) askAgain('google');
    } finally {
      googleView.busy = false;
      ctx.refresh({ force: true });
    }
  },
  'google-off'(el) { googleView.confirmOff = el.dataset.what; ctx.refresh({ force: true }); },
  'google-off-cancel'() { googleView.confirmOff = false; ctx.refresh({ force: true }); },
  async 'google-off-confirm'(el) {
    if (googleView.busy) return;
    googleView.busy = `google-off-confirm:${el.dataset.what}`;
    try {
      const what = el.dataset.what;
      await disconnectGoogle(what);
      googleView.confirmOff = false;
      ctx.toast(`${what === 'tasks' ? 'Google Tasks' : 'Google Calendar'} turned off`);
    } catch (err) {
      ctx.toast(err.message, { error: true });
    } finally {
      googleView.busy = false;
      askAgain('google');
      ctx.refresh({ force: true });
    }
  },
  'key-ask'(el) { keyView.confirm = el.dataset.id; ctx.refresh({ force: true }); },
  'key-cancel'() { keyView.confirm = null; ctx.refresh({ force: true }); },
  async 'key-revoke'(el) {
    el.disabled = true;
    keyView.confirm = null;
    try {
      await mulloAccount().server(mulloServer(), '/api/keys/revoke', { id: el.dataset.id });
      ctx.toast('Key revoked. It stops working now.');
    } catch (err) { ctx.toast(err.message, { error: true }); }
    askAgain('keys');
    ctx.refresh({ force: true });
  },
  'server-use'(form) {
    if (inAndroidApp()) {
      const problem = askToUseServer(form.elements.url.value, form.elements.key.value);
      if (problem) ctx.toast(problem, { error: true });
      return;
    }
    const clean = checkServer(form.elements.url.value, form.elements.key.value);
    if (clean.problem) { ctx.toast(clean.problem, { error: true }); return; }
    serverView.pending = clean;
    ctx.refresh({ force: true });
  },
  async 'server-confirm'(el) {
    const pending = serverView.pending;
    if (!pending) return;
    el.disabled = true;
    const leaving = !ctx.config?.ownServer;
    try {
      if (leaving) await account().endAllAccess(mulloServer(), { keepThisDevice: true });
    } catch (err) {
      el.disabled = false;
      ctx.toast(`Your server wasn't changed: ${err.message}`, { error: true });
      return;
    }
    const mulloSession = leaving ? deviceSessionStore.load() : null;
    if (mulloSession) mulloSessionStore.save(mulloSession);
    deviceSessionStore.clear();
    keepBrowserServer(pending);
    ctx.toast('Switching to your server');
    setTimeout(() => location.reload(), 600);
  },
  'server-cancel'() {
    serverView.pending = null;
    serverView.back = false;
    ctx.refresh({ force: true });
  },
  'server-mullo'() {
    if (!inAndroidApp()) { serverView.back = true; ctx.refresh({ force: true }); return; }
    const problem = askToUseMulloServer();
    if (problem) ctx.toast(problem, { error: true });
  },
  'server-back-confirm'() {
    const mulloSession = mulloSessionStore.load();
    if (mulloSession) deviceSessionStore.save(mulloSession); else deviceSessionStore.clear();
    mulloSessionStore.clear();
    dropBrowserServer();
    ctx.toast('Back to Mullo\'s server');
    setTimeout(() => location.reload(), 600);
  },
  'server-setup'(el) {
    const server = mulloServer();
    if (server) openOutside(`${server}/setup${Number(el.dataset.from) ? `?from=${el.dataset.from}` : ''}`);
  },
  async 'server-count'(el) {
    el.disabled = true;
    serverView.counts = await compareCounts();
    ctx.refresh({ force: true });
  },
  'connect-ask'(el) { connectConfirm = el.dataset.id; ctx.refresh({ force: true }); },
  'connect-cancel'() { connectConfirm = null; ctx.refresh({ force: true }); },
  async 'connect-remove'(el) {
    el.disabled = true;
    connectConfirm = null;
    try {
      const res = await account().request(`auth/v1/user/oauth/grants?client_id=${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 204) throw new Error(`The account server answered ${res.status}.`);
      ctx.toast('Disconnected. It can\'t read your notes any more.');
    } catch (err) { ctx.toast(err.message, { error: true }); }
    askAgain('apps', 'keys');
    forgetConnectedApps();
    ctx.refresh({ force: true });
  },
};

export function leave(section) {
  if (!['google', 'google-calendar', 'google-tasks'].includes(section)) { googleView.confirmOff = false; googleView.waiting = false; }
  if (section !== 'connections') connSheet = null;
  if (section !== 'developers' && section !== 'ai') {
    connectConfirm = null; keyView.fresh = null; keyView.confirm = null;
    serverView.counts = null; serverView.pending = null; serverView.back = false;
  }
}
