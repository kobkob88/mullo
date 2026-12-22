import { h, userText } from '../dom.js';
import { ctx } from '../context.js';
import { clearDraft } from '../drafts.js';
import { APP_VERSION } from '../../core/version.js';
import { getRecording } from '../../domain/recordings.js';
import { inAndroidApp, inPhoneApp } from '../../core/native.js';
import { mulloAccount } from '../../core/account.js';
import { knownPlan } from '../../core/ai-plan.js';
import { relativeDay } from '../../core/dates.js';
import { reportNote, reportAbout, lastScreen, detailsNow, detailsText, platformOf, mailtoHref, shrinkImage, sendReport, MAX_TEXT } from '../../domain/report.js';
import { subpage, openOutside, mulloServer } from './kit.js';

export const reportView = { text: '', shot: null, details: false, sent: false, sending: false, error: null };

function reportEnv() {
  return {
    version: APP_VERSION,
    platform: platformOf({ android: inAndroidApp(), phoneApp: inPhoneApp() }),
    userAgent: navigator.userAgent,
    hash: lastScreen(),
    plan: knownPlan(mulloAccount().user()?.id)?.plan ?? null,
    language: navigator.language,
    noteId: reportNote(),
  };
}

export async function reportPage() {
  const server = mulloServer();
  const canSend = Boolean(server && mulloAccount().user()) && navigator.onLine !== false;
  const noteId = reportNote();
  const note = noteId ? await getRecording(noteId) : null;
  const details = detailsNow(reportEnv());
  const why = !server ? 'Reports go to Mullo\'s server, which this setup doesn\'t use.'
    : !mulloAccount().user() ? 'Sign in to Mullo to send a report from here.'
      : 'You\'re offline.';
  return subpage('Report a problem',
    reportView.sent ? h('p', { class: 'notice notice--info' }, 'Thanks, it reached us.') : null,
    h('form', { class: 'card stack', data: { action: 'report-send' } },
      note ? h('p', { class: 'muted small' }, `About the note from ${relativeDay(note.local_date)}`) : null,
      h('label', { class: 'field' },
        h('span', { class: 'field__label' }, 'What happened?'),
        h('textarea', { name: 'text', rows: '6', dir: 'auto', maxlength: String(MAX_TEXT), placeholder: 'What you did, what you expected, what happened instead', data: { action: 'report-text', draft: 'report-text' } }, reportView.text)),
      canSend
        ? (reportView.shot
          ? h('div', { class: 'row report-shot' },
            h('img', { src: reportView.shot.url, alt: 'Your screenshot', class: 'report-shot__img' }),
            h('button', { type: 'button', class: 'btn btn--ghost', data: { action: 'report-shot-remove' } }, 'Remove'))
          : h('label', { class: 'btn btn--ghost report-shot__pick' }, 'Add a screenshot',
            h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', data: { action: 'report-shot' } })))
        : null,
      h('p', { class: 'muted small' }, 'We also send: Mullo version, device, screen, plan and recent errors. Never your notes. ',
        h('button', { type: 'button', class: 'btn btn--ghost btn--small', data: { action: 'report-details' } }, reportView.details ? 'Hide' : 'See what\'s sent')),
      reportView.details ? userText('pre', detailsText(details), { class: 'report-details' }) : null,
      reportView.error ? h('p', { class: 'notice notice--alert' }, reportView.error) : null,
      canSend ? null : h('p', { class: 'small' }, `${why} Email us instead: it opens your email app with the details filled in.`),
      h('div', { class: 'row' },
        canSend ? h('button', { type: 'submit', class: 'btn btn--primary', disabled: reportView.sending }, reportView.sending ? 'Sending…' : 'Send') : null,
        h('button', { type: 'button', class: canSend ? 'btn btn--ghost' : 'btn btn--primary', data: { action: 'report-email' } }, 'Email us instead'))));
}

export const actions = {
  'report-text'(el) { reportView.text = el.value; reportView.sent = false; },
  async 'report-shot'(el) {
    const file = el.files?.[0];
    el.value = '';
    if (!file) return;
    try {
      reportView.shot = await shrinkImage(file);
      reportView.error = null;
    } catch (err) {
      reportView.error = err.message;
    }
    ctx.refresh({ force: true });
  },
  'report-shot-remove'() { reportView.shot = null; ctx.refresh({ force: true }); },
  'report-details'() { reportView.details = !reportView.details; ctx.refresh({ force: true }); },
  'report-email'() {
    openOutside(mailtoHref(reportView.text, detailsNow(reportEnv())));
  },
  async 'report-send'(form) {
    if (reportView.sending) return;
    reportView.text = form.elements.text.value;
    reportView.sending = true;
    reportView.error = null;
    ctx.refresh({ force: true });
    const res = await sendReport((url, path, body) => mulloAccount().server(url, path, body), mulloServer(), {
      text: reportView.text, details: detailsNow(reportEnv()), screenshot: reportView.shot?.b64 ?? null,
    });
    reportView.sending = false;
    if (res.ok) {
      Object.assign(reportView, { text: '', shot: null, details: false, sent: true });
      clearDraft('report-text');
      reportAbout(null);
    } else {
      reportView.error = res.offline ? `${res.error} Your report is still here; send it when you're back online, or email us instead.` : res.error;
    }
    ctx.refresh({ force: true });
  },
};

export function leave(section) {
  if (section !== 'report') { reportView.sent = false; reportView.details = false; reportView.error = null; }
}
