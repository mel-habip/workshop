// Shared dictation helper (Web Speech API): words appear in a text box as they are spoken, appended to
// whatever is already typed. Chrome on Android has it; the audio goes to the browser's speech service,
// not to our AI. It never submits anything by itself: callers keep a "send" button so Mel can fix
// mis-heard words first. Same behaviour as the food screen's own copy (food.js predates this module).
import { toast } from './core.js';

const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

export const canDictate = Boolean(SpeechRec);
export const MIC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>';

/** The one live dictation: { rec, input, stopping, onState }. */
let live = null;

export const isListening = () => Boolean(live && !live.stopping);

function notify() {
  live?.onState?.(isListening());
}

/**
 * Start listening into `input` (an <input> or <textarea>). onState(listening) runs on every change, so
 * the caller can restyle its mic button. Single utterance: it stops after a pause (Chrome on Android
 * duplicates words in continuous mode); tapping the mic again carries on where it left off.
 */
export function startDictation(input, { onState, maxLength = 1500 } = {}) {
  if (!SpeechRec) return false;
  abortDictation();
  let rec;
  try {
    rec = new SpeechRec();
  } catch (err) {
    console.error(err);
    toast("Voice input isn't available in this browser.", { error: true });
    return false;
  }
  rec.lang = navigator.language || 'en-US';
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  const base = input.value.replace(/\s+$/, '');
  const me = { rec, input, stopping: false, onState };

  rec.onresult = (e) => {
    if (live !== me || !input.isConnected) return;
    let said = '';
    for (let i = 0; i < e.results.length; i += 1) said += e.results[i][0]?.transcript || '';
    said = said.replace(/\s+/g, ' ').trim();
    input.value = (base && said ? `${base} ${said}` : base || said).slice(0, maxLength);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.scrollTop = input.scrollHeight;
  };
  rec.onerror = (e) => {
    if (live !== me) return; // aborted on purpose
    const code = e.error;
    console.warn('Speech recognition error:', code, e.message);
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      toast('Voice input needs microphone permission. Allow the microphone for this app in Chrome, then try again.', { error: true });
    } else if (code === 'audio-capture') {
      toast("Couldn't use the microphone. Is another app using it?", { error: true });
    } else if (code === 'network') {
      toast('Voice input needs an internet connection on the phone.', { error: true });
    } else if (code !== 'no-speech' && code !== 'aborted') {
      toast('Voice input stopped. Try again or type it.', { error: true });
    }
  };
  rec.onend = () => {
    if (live !== me) return;
    live = null;
    onState?.(false);
  };
  try {
    rec.start();
  } catch (err) {
    console.error(err);
    toast("Couldn't start voice input. Try again.", { error: true });
    return false;
  }
  live = me;
  notify();
  return true;
}

/** Stop listening but keep the last words (they arrive just before `end`). */
export function stopDictation() {
  if (!live) return;
  live.stopping = true;
  notify();
  try { live.rec.stop(); } catch { abortDictation(); }
}

/** Stop at once and drop anything still in flight (navigation, sending, closing a sheet). */
export function abortDictation() {
  if (!live) return;
  const me = live;
  live = null;
  try { me.rec.abort(); } catch { /* already stopped */ }
  me.onState?.(false);
}

/** Wire a mic button to a text box: tap to start, tap again to stop. Hides the button without speech support. */
export function wireMic(button, input, opts = {}) {
  if (!SpeechRec) { button.hidden = true; return; }
  const paint = (on) => {
    button.classList.toggle('is-listening', on);
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', on ? 'Stop dictation' : 'Dictate');
    opts.onState?.(on);
  };
  button.addEventListener('mousedown', (e) => e.preventDefault()); // keep the keyboard as it was
  button.onclick = () => {
    if (live && live.input === input && !live.stopping) stopDictation();
    else if (!live || live.input !== input) startDictation(input, { ...opts, onState: paint });
  };
}

window.addEventListener('hashchange', abortDictation);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') abortDictation(); });
