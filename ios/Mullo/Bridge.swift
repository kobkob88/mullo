import Foundation

enum Bridge {
    static let script = """
    (() => {
      const post = (name, msg) => window.webkit.messageHandlers[name].postMessage(msg);
      const bytes = (b64) => {
        if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(b64);
        const s = atob(b64);
        const out = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
        return out;
      };
      window.MulloWatch = {
        list: () => post('mulloWatch', { op: 'list' }),
        done: (id) => { post('mulloWatch', { op: 'done', id: String(id) }); },
        audio: async (id) => {
          const b64 = await post('mulloWatch', { op: 'audio', id: String(id) });
          return b64 ? new Response(new Blob([bytes(b64)], { type: 'audio/mp4' })) : new Response(null, { status: 404 });
        },
        sendReply: (json) => { post('mulloWatch', { op: 'reply', json: String(json) }).catch(() => {}); return true; },
      };
      const SESSION_DISK = 'echo:session';
      const sessionNow = () => {
        if (typeof window.__mulloSession === 'string' && window.__mulloSession) return window.__mulloSession;
        try {
          const old = localStorage.getItem(SESSION_DISK);
          if (old) {
            window.__mulloSession = old;
            post('mulloSession', { op: 'save', json: old })
              .then((kept) => { if (kept === true) localStorage.removeItem(SESSION_DISK); })
              .catch(() => {});
            return old;
          }
        } catch { }
        return '';
      };
      window.__mulloSessionFromNative = (json) => {
        try {
          const now = JSON.parse(window.__mulloSession || 'null');
          const next = JSON.parse(json);
          if (now?.user?.id && next?.user?.id === now.user.id) window.__mulloSession = json;
        } catch { }
      };
      window.MulloRecorder = {
        start: (id) => post('mulloRecorder', { op: 'start', ...(id ? { id: String(id) } : {}) }),
        poll: () => post('mulloRecorder', { op: 'poll' }),
        pause: () => post('mulloRecorder', { op: 'pause' }),
        resume: () => post('mulloRecorder', { op: 'resume' }),
        stop: async (opts) => {
          const r = await post('mulloRecorder', { op: 'stop', upload: Boolean(opts && opts.upload), keep: Boolean(opts && opts.keep) });
          let upload = null;
          try { upload = r?.upload ? JSON.parse(r.upload) : null; } catch { upload = null; }
          return { blob: new Blob([bytes(r?.audio || '')], { type: r?.mime || 'audio/mp4' }), durationMs: r?.duration_ms || 0, pauses: Array.isArray(r?.pauses) ? r.pauses : null, upload, id: typeof r?.id === 'string' ? r.id : null };
        },
        saved: (id) => { post('mulloRecorder', { op: 'saved', id: String(id) }).catch(() => {}); },
      };
      window.MulloGoogle = {
        available: () => true,
        signIn: (nonceHash) => {
          post('mulloSignIn', { op: 'google', nonce: String(nonceHash) })
            .catch(() => JSON.stringify({ error: 'Google sign-in didn\\'t work.' }))
            .then((json) => window.dispatchEvent(new CustomEvent('mullo-google', { detail: json })));
        },
      };
      window.MulloApple = {
        signIn: (nonceHash) => post('mulloSignIn', { op: 'apple', nonce: String(nonceHash) }),
        code: () => post('mulloSignIn', { op: 'apple-code' }),
      };
      window.MulloStore = {
        product: () => post('mulloStore', { op: 'product' }),
        products: () => post('mulloStore', { op: 'products' }),
        buy: (userId, plan) => post('mulloStore', { op: 'buy', userId: String(userId), plan: plan === 'max' ? 'max' : 'pro' }),
        current: () => post('mulloStore', { op: 'current' }),
        restore: () => post('mulloStore', { op: 'restore' }),
        manage: () => { post('mulloStore', { op: 'manage' }); },
      };
      window.MulloOnPhone = {
        status: (language) => post('mulloOnPhone', { op: 'status', language: String(language ?? '') }),
        set: (on, language) => post('mulloOnPhone', { op: 'set', on: Boolean(on), language: String(language ?? '') }),
        can: (language, target) => post('mulloOnPhone', { op: 'can', language: String(language ?? ''), target: String(target ?? '') }),
        put: (id, b64, first) => post('mulloOnPhone', { op: 'put', id: String(id), b64: String(b64), first: Boolean(first) }),
        start: (id, language) => post('mulloOnPhone', { op: 'start', id: String(id), language: String(language ?? '') }),
        result: (id) => post('mulloOnPhone', { op: 'result', id: String(id) }),
      };
      window.MulloNative = {
        saveSession: (json) => { window.__mulloSession = String(json); post('mulloSession', { op: 'save', json: String(json) }).catch(() => {}); },
        loadSession: () => sessionNow(),
        clearSession: () => {
          window.__mulloSession = '';
          try { localStorage.removeItem(SESSION_DISK); } catch { }
          post('mulloSession', { op: 'clear' }).catch(() => {});
        },
        watchPrefs: (json) => post('mulloWatch', { op: 'prefs', json: String(json ?? '') }),
        recordingStarted: () => { post('mulloNative', { op: 'recording', on: true }); return 'ok'; },
        recordingStopped: () => { post('mulloNative', { op: 'recording', on: false }); },
        shareFile: (name, mime, b64) => {
          if (!['image/png', 'application/pdf'].includes(mime) || !b64 || b64.length > 20000000) return false;
          post('mulloNative', { op: 'shareFile', name: String(name), mime, b64: String(b64) });
          return true;
        },
        setReminders: (json) => { post('mulloNative', { op: 'reminders', json: String(json) }); },
        morningSummary: () => true,
        eveningSummary: () => true,
        afternoonCheck: () => true,
        nudgeAnswers: () => JSON.stringify(window.__mulloNudgeAnswers || []),
        nudgeAnswersDone: (json) => {
          const done = new Set(JSON.parse(json));
          window.__mulloNudgeAnswers = (window.__mulloNudgeAnswers || []).filter((a) => !done.has(a.key));
          post('mulloNative', { op: 'nudgeDone', json: String(json) });
        },
        reminderTaps: () => JSON.stringify(window.__mulloReminderTaps || []),
        reminderTapsDone: (json) => {
          const done = new Set(JSON.parse(json));
          window.__mulloReminderTaps = (window.__mulloReminderTaps || []).filter((t) => !done.has(t.key));
          post('mulloNative', { op: 'tapsDone', json: String(json) });
        },
        uploadPut: (id, b64, first) => post('mulloUpload', { op: 'put', id: String(id), b64: String(b64), first: Boolean(first) }),
        uploadStart: (id, json) => post('mulloUpload', { op: 'start', id: String(id), json: String(json) }),
        uploadResult: (id) => post('mulloUpload', { op: 'result', id: String(id) }),
        uploads: () => post('mulloUpload', { op: 'list' }),
        uploadForget: (id) => { post('mulloUpload', { op: 'forget', id: String(id) }); },
        uploadCancel: (id) => { post('mulloUpload', { op: 'cancel', id: String(id) }).catch(() => {}); },
        uploadPrefs: (json) => { post('mulloUpload', { op: 'prefs', json: String(json ?? '') }).catch(() => {}); },
        pushInfo: () => post('mulloPush', { op: 'info' }),
        watchInboxLog: () => post('mulloWatch', { op: 'log' }),
        appBuild: () => '\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "")',
      };
    })();
    """
}
