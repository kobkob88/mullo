export function liveTranscribeSupported() {
  return Boolean(globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition);
}

export function startLiveTranscribe({ lang, elapsed, onUpdate }) {
  const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  if (!Recognition) return null;

  const segments = [];
  let interim = '';
  let active = true;
  let segStart = elapsed();
  let rec = null;

  const emit = () => onUpdate?.({ segments: [...segments], interim });

  function begin() {
    rec = new Recognition();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (event) => {
      interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result[0].transcript.trim();
        if (!text) continue;
        if (result.isFinal) {
          segments.push({ speaker: null, text, start_ms: segStart, end_ms: elapsed() });
          segStart = elapsed();
        } else {
          interim = text;
        }
      }
      emit();
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') active = false;
    };
    rec.onend = () => { if (active) { segStart = elapsed(); try { rec.start(); } catch {  } } };
    rec.start();
  }

  begin();
  return {
    pause() { active = false; rec?.stop(); },
    resume() { active = true; segStart = elapsed(); begin(); },
    stop() {
      active = false;
      try { rec?.stop(); } catch {  }
      if (interim) segments.push({ speaker: null, text: interim, start_ms: segStart, end_ms: elapsed() });
      interim = '';
      return segments;
    },
  };
}
