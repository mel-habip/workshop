// Pip, the chat assistant screen (#chat). Server side: server/assistant.js.
// Nothing here calls the AI by itself: only sending a message or tapping the weekly recap card does.
import { api, esc, $, toast, todayStr, fmtDate, confirmSheet, openSheet, fun } from './core.js';

const ICON = {
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h13M13 6l6 6-6 6"/></svg>',
  mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  notes: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h8l4 4v14H7z"/><path d="M15 3v4h4M10 12h6M10 16h4"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};

const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

const GREETINGS = {
  morning: ["Morning! I'm Pip. I know your food log and your lifts, and I can log things for you. What's up?", 'Rise and grind (or just rise, that counts). Tell me what you ate or lifted, or ask me anything about it.'],
  day: ["Hey, Pip here. Ask me about your food or training, or just tell me what you ate and I'll log it.", 'Pip reporting for duty. Questions, logging, gentle heckling: all available.'],
  evening: ["Evening! Want to log dinner, check your protein, or ask how the week's going?", "Pip here. Tell me what you had, what you lifted, or what you're wondering about."],
  night: ['Burning the midnight oil? I am awake. I am always awake. Ask away.', 'Late-night Pip, at your service. No judgement, only data.'],
};

const st = {
  root: null,
  data: null, // GET /api/assistant
  sending: false,
  failed: null, // { text, error } when the last send failed
  recapBusy: false,
  recapOpen: false,
  dictation: null,
  stopping: false,
  abort: null, // AbortController for window listeners of this render
};

export async function render(view) {
  abortDictation();
  st.abort?.abort();
  st.abort = new AbortController();
  st.failed = null;
  st.hello = null;
  const root = document.createElement('div');
  root.className = 'chat';
  root.innerHTML = `
    <header class="chat-head">
      <div class="chat-avatar" aria-hidden="true"><i></i><i></i></div>
      <div class="grow">
        <div class="chat-name">Pip</div>
        <div class="chat-sub" data-sub>your pocket coach</div>
      </div>
      <button class="btn btn-ghost btn-icon" data-act="notes" aria-label="What Pip knows about you">${ICON.notes}<span class="chat-count" data-count hidden></span></button>
      <button class="btn btn-ghost btn-icon" data-act="new" aria-label="New chat">${ICON.plus}</button>
    </header>
    <div class="chat-log" data-log aria-live="polite"><div class="empty"><span class="spinner"></span></div></div>
    <form class="chat-compose" data-form>
      <textarea class="chat-input" data-input rows="1" maxlength="2000" enterkeyhint="send" placeholder="Ask Pip or log something..." aria-label="Message to Pip"></textarea>
      <button class="btn btn-ghost btn-icon chat-mic" type="button" data-act="mic" aria-label="Dictate" ${SpeechRec ? '' : 'hidden'}>${ICON.mic}</button>
      <button class="btn btn-primary btn-icon" type="submit" data-send aria-label="Send">${ICON.send}</button>
    </form>`;
  view.append(root);
  st.root = root;
  wire(root);
  keyboardSafe(root);
  try {
    st.data = await api('GET', `/api/assistant?today=${todayStr()}`);
  } catch (err) {
    if (st.root !== root) return;
    $('[data-log]', root).innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    return;
  }
  if (st.root !== root) return;
  paint();
  if (st.data.messages.length) scrollDown(false);
}

const alive = (root = st.root) => Boolean(root?.isConnected);

/* ---------- painting ---------- */

function paint() {
  const r = st.root;
  const d = st.data;
  $('[data-sub]', r).textContent = d.chat_cost_usd > 0 ? `your pocket coach · this chat ${money(d.chat_cost_usd)}` : 'your pocket coach';
  const count = $('[data-count]', r);
  count.hidden = !d.memory_count;
  count.textContent = d.memory_count;
  const log = $('[data-log]', r);
  const parts = [];
  if (!d.ai_ready) parts.push('<div class="chat-banner">No Anthropic API key on the server yet, so Pip cannot talk. Add it to the .env file and restart.</div>');
  parts.push(recapHtml());
  if (!d.messages.length) parts.push(emptyHtml());
  for (const m of d.messages) parts.push(msgHtml(m));
  if (st.failed) {
    parts.push(msgHtml({ role: 'user', text: st.failed.text, actions: [] }));
    parts.push(`<div class="msg pip err"><div class="bubble">${esc(st.failed.error)}<button class="chat-retry" data-act="retry">Try again</button></div></div>`);
  }
  if (st.sending) parts.push(msgHtml({ role: 'user', text: st.sending, actions: [] }), '<div class="msg pip"><div class="bubble typing" aria-label="Pip is typing"><i></i><i></i><i></i></div></div>');
  log.innerHTML = parts.join('');
  r.classList.toggle('is-thinking', Boolean(st.sending));
  syncCompose();
}

function emptyHtml() {
  if (!st.hello) {
    const h = new Date().getHours();
    const pool = GREETINGS[h < 5 ? 'night' : h < 11 ? 'morning' : h < 17 ? 'day' : h < 23 ? 'evening' : 'night'];
    st.hello = pool[Math.floor(Math.random() * pool.length)];
  }
  const hello = st.hello;
  const starters = st.data.starters.map((s) => `<button class="chat-starter" data-prompt="${esc(s.prompt)}"><span aria-hidden="true">${esc(s.emoji || '💬')}</span>${esc(s.label)}</button>`).join('');
  return `<div class="msg pip"><div class="bubble">${esc(hello)}</div></div>
    <div class="chat-starters">${starters}</div>
    <p class="chat-hint">Try: "2 eggs and toast for breakfast", "did 3x8 squats at 90", "I weigh 80.2 today". Pip can add entries but never edits or deletes old ones.</p>`;
}

function recapHtml() {
  const rc = st.data.recap;
  if (!rc?.available) return '';
  const range = `${shortDate(rc.week_start)} to ${shortDate(rc.week_end)}`;
  if (rc.text) {
    return `<details class="chat-recap" ${st.recapOpen ? 'open' : ''}>
      <summary><span aria-hidden="true">🗞️</span> Last week's recap <span class="muted">· ${esc(range)}</span></summary>
      <div class="chat-md">${md(rc.text)}</div></details>`;
  }
  return `<button class="chat-recap chat-recap-cta" data-act="recap" ${st.recapBusy ? 'disabled' : ''}>
    <span aria-hidden="true">🗞️</span>
    <span class="grow"><b>Last week's recap</b><span class="muted small"> · ${esc(range)}</span><br>
    <span class="muted small">${st.recapBusy ? 'Pip is writing it...' : 'Tap and Pip writes it (once, about a tenth of a cent)'}</span></span>
    ${st.recapBusy ? '<span class="spinner"></span>' : ''}</button>`;
}

function msgHtml(m) {
  if (m.role === 'user') return `<div class="msg me"><div class="bubble">${esc(m.text).replace(/\n/g, '<br>')}</div></div>`;
  const receipts = (m.actions || []).map(receiptHtml).join('');
  return `<div class="msg pip"><div class="bubble chat-md">${md(m.text)}</div>${receipts}</div>`;
}

function receiptHtml(a) {
  if (a.kind === 'remember' || a.kind === 'forget') {
    return `<div class="receipt note"><span aria-hidden="true">${a.kind === 'remember' ? '📝' : '🧽'}</span><span class="grow">${esc(a.summary)}</span></div>`;
  }
  const side = a.undone ? '<span class="receipt-done">undone</span>'
    : a.undoable ? `<button class="receipt-undo" data-undo="${a.id}">Undo</button>` : '';
  return `<div class="receipt${a.undone ? ' is-undone' : ''}"><span class="receipt-tick" aria-hidden="true">${a.undone ? '↩' : '✓'}</span><span class="grow">${esc(a.summary)}</span>${side}</div>`;
}

/** Minimal, safe markdown: escape everything first, then allow **bold**, "- " / "1." lists and line breaks. */
export function md(text) {
  const inline = (s) => s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  const out = [];
  let list = null;
  let para = [];
  const flushPara = () => { if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; };
  const flushList = () => { if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; };
  for (const line of esc(text).split(/\r?\n/)) {
    const m = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (m) {
      flushPara();
      const tag = m[2] ? 'ol' : 'ul';
      if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
      list.items.push(m[3]);
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line.trim().replace(/^#{1,6}\s+/, ''));
    }
  }
  flushPara();
  flushList();
  return out.join('');
}

const money = (n) => `$${n < 0.1 ? n.toFixed(3) : n.toFixed(2)}`;
const shortDate = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

function syncCompose() {
  const r = st.root;
  if (!alive(r)) return;
  const busy = Boolean(st.sending);
  $('[data-send]', r).disabled = busy;
  $('[data-send]', r).innerHTML = busy ? '<span class="spinner"></span>' : ICON.send;
  const listening = Boolean(st.dictation) && !st.stopping;
  const mic = $('[data-act="mic"]', r);
  mic.classList.toggle('is-listening', listening);
  mic.setAttribute('aria-pressed', String(listening));
  $('[data-input]', r).placeholder = listening ? 'Listening...' : 'Ask Pip or log something...';
}

function scrollDown(smooth = true) {
  requestAnimationFrame(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }));
}

/* ---------- events ---------- */

function wire(root) {
  root.addEventListener('toggle', (e) => { if (e.target.matches?.('.chat-recap')) st.recapOpen = e.target.open; }, true);
  const input = $('[data-input]', root);
  const grow = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  };
  input.addEventListener('input', grow);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send(input.value);
    }
  });
  $('[data-form]', root).addEventListener('submit', (e) => {
    e.preventDefault();
    send(input.value);
  });
  $('[data-act="mic"]', root).addEventListener('mousedown', (e) => e.preventDefault()); // keep the keyboard as it is
  root.addEventListener('click', async (e) => {
    const undoBtn = e.target.closest('[data-undo]');
    if (undoBtn) return undo(Number(undoBtn.dataset.undo), undoBtn);
    const starter = e.target.closest('[data-prompt]');
    if (starter) return send(starter.dataset.prompt);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'mic') toggleDictation();
    else if (act === 'new') newChat();
    else if (act === 'notes') openNotes();
    else if (act === 'recap') writeRecap();
    else if (act === 'retry' && st.failed) { const t = st.failed.text; st.failed = null; send(t); }
  });
}

async function send(raw) {
  const text = String(raw || '').trim();
  const root = st.root;
  if (!text || st.sending || !st.data) return;
  abortDictation();
  const input = $('[data-input]', root);
  input.value = '';
  input.style.height = 'auto';
  st.failed = null;
  st.sending = text;
  paint();
  scrollDown();
  try {
    const res = await api('POST', '/api/assistant/message', { text, today: todayStr(), tz: new Date().getTimezoneOffset() });
    st.data.messages.push(...res.messages);
    st.data.chat_cost_usd = res.chat_cost_usd;
    const reply = res.messages[res.messages.length - 1];
    if (reply.actions.some((a) => a.kind === 'remember' || a.kind === 'forget')) st.data.memory_count = await memoryCount();
    afterWrites(reply.actions);
  } catch (err) {
    st.failed = { text, error: err.message };
  } finally {
    st.sending = false;
  }
  if (st.root !== root || !alive(root)) return;
  paint();
  scrollDown();
}

/** Let the gamification layer react to what Pip logged, exactly as the Food and Gym screens do. */
function afterWrites(actions) {
  for (const a of actions) {
    if (a.kind === 'food') fun('food', { date: a.date || todayStr() });
    else if (a.kind === 'fast') fun('fast', { date: a.date, fasted: true });
    else if (a.kind === 'weight') fun('weight');
    else if (a.kind === 'sets' && a.pr) fun('pr', { name: a.pr, text: 'New personal record, logged by Pip' });
  }
}

async function memoryCount() {
  try { return (await api('GET', '/api/assistant/memory')).notes.length; } catch { return st.data.memory_count; }
}

async function undo(id, btn) {
  btn.disabled = true;
  try {
    const { action } = await api('POST', `/api/assistant/actions/${id}/undo`);
    for (const m of st.data.messages) m.actions = (m.actions || []).map((a) => (a.id === id ? action : a));
    toast('Undone. Poof.');
    paint();
  } catch (err) {
    btn.disabled = false;
    toast(err.message, { error: true });
  }
}

async function newChat() {
  if (st.sending) return;
  if (!st.data.messages.length) { toast('Already a fresh chat. Squeaky clean.'); return; }
  try {
    await api('POST', '/api/assistant/new');
    st.data.messages = [];
    st.data.chat_cost_usd = 0;
    st.failed = null;
    paint();
    window.scrollTo(0, 0);
  } catch (err) {
    toast(err.message, { error: true });
  }
}

async function writeRecap() {
  if (st.recapBusy) return;
  st.recapBusy = true;
  paint();
  try {
    const { recap } = await api('POST', '/api/assistant/recap', { today: todayStr() });
    st.data.recap = recap;
    st.recapOpen = true;
  } catch (err) {
    toast(err.message, { error: true });
  } finally {
    st.recapBusy = false;
  }
  if (alive()) paint();
}

/* ---------- "What I know about you" ---------- */

async function openNotes() {
  let notes;
  try {
    ({ notes } = await api('GET', '/api/assistant/memory'));
  } catch (err) {
    toast(err.message, { error: true });
    return;
  }
  const sheet = openSheet(`
    <div class="row between"><h3 class="title">What I know about you</h3></div>
    <p class="small muted">Pip writes short notes when you mention something worth remembering, and reads them before every answer. Tap a note to edit it.</p>
    <div class="notes-list" data-notes></div>
    <form class="row" data-add>
      <input class="input grow" data-new maxlength="200" placeholder="Add a note, e.g. Vegetarian on weekdays">
      <button class="btn" type="submit">Add</button>
    </form>
    <div class="row wrap">
      <button class="btn btn-ghost small" data-wipe>Forget all notes</button>
      <button class="btn btn-ghost small" data-clear>Clear chat history</button>
    </div>`);
  const list = $('[data-notes]', sheet);
  const draw = () => {
    list.innerHTML = notes.length ? notes.map((n) => `
      <div class="note-row" data-id="${n.id}">
        <input class="note-text" value="${esc(n.text)}" maxlength="200" aria-label="Note">
        <span class="note-date">${esc(fmtDate(n.created_at.slice(0, 10)))}</span>
        <button class="btn btn-ghost btn-icon" data-del aria-label="Delete note">${ICON.x}</button>
      </div>`).join('') : '<div class="empty small">Nothing yet. Tell Pip things like "remember I hate mushrooms".</div>';
    $('[data-wipe]', sheet).disabled = !notes.length;
  };
  const setNotes = (n) => {
    notes = n;
    if (st.data) st.data.memory_count = notes.length;
    draw();
    if (alive()) paint();
  };
  draw();
  list.addEventListener('click', async (e) => {
    const row = e.target.closest('.note-row');
    if (!row || !e.target.closest('[data-del]')) return;
    try { setNotes((await api('DELETE', `/api/assistant/memory/${row.dataset.id}`)).notes); } catch (err) { toast(err.message, { error: true }); }
  });
  list.addEventListener('change', async (e) => {
    const row = e.target.closest('.note-row');
    if (!row || !e.target.matches('.note-text')) return;
    try {
      setNotes((await api('PATCH', `/api/assistant/memory/${row.dataset.id}`, { text: e.target.value })).notes);
      toast('Note updated.');
    } catch (err) { toast(err.message, { error: true }); }
  });
  list.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.note-text')) e.target.blur(); });
  $('[data-add]', sheet).addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = $('[data-new]', sheet);
    if (!inp.value.trim()) return;
    try {
      setNotes((await api('POST', '/api/assistant/memory', { text: inp.value })).notes);
      inp.value = '';
    } catch (err) { toast(err.message, { error: true }); }
  });
  $('[data-wipe]', sheet).addEventListener('click', async () => {
    if (!(await confirmSheet(`Forget all ${notes.length} notes? Pip starts from scratch (your food and gym data stay).`, { confirmLabel: 'Forget all' }))) return;
    try {
      notes = (await api('DELETE', '/api/assistant/memory')).notes;
      if (st.data) st.data.memory_count = 0;
      if (alive()) paint();
      toast('Memory wiped. Who are you again?');
    } catch (err) { toast(err.message, { error: true }); }
  });
  $('[data-clear]', sheet).addEventListener('click', async () => {
    if (!(await confirmSheet('Delete every chat with Pip? Entries Pip logged stay; only the conversations and their Undo buttons go.', { confirmLabel: 'Clear history' }))) return;
    try {
      await api('DELETE', '/api/assistant/history');
      if (st.data) { st.data.messages = []; st.data.chat_cost_usd = 0; }
      st.failed = null;
      if (alive()) paint();
      toast('Chat history cleared.');
    } catch (err) { toast(err.message, { error: true }); }
  });
}

/* ---------- keyboard: keep the composer above the on-screen keyboard ---------- */

function keyboardSafe(root) {
  const vv = window.visualViewport;
  if (!vv) return;
  const update = () => {
    if (!alive(root)) return;
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    root.style.setProperty('--kb', kb > 80 ? `${kb}px` : '0px');
    root.classList.toggle('kb-open', kb > 80);
  };
  vv.addEventListener('resize', update, { signal: st.abort.signal });
  vv.addEventListener('scroll', update, { signal: st.abort.signal });
  $('[data-input]', root).addEventListener('focus', () => setTimeout(() => { update(); scrollDown(); }, 300));
  update();
}

/* ---------- dictation (Web Speech API, same approach as the Food screen; never auto-sends) ---------- */

function toggleDictation() {
  if (st.dictation && !st.stopping) {
    st.stopping = true;
    syncCompose();
    try { st.dictation.stop(); } catch { abortDictation(); }
  } else if (!st.dictation) startDictation();
}

function startDictation() {
  if (!SpeechRec || st.sending || !alive()) return;
  const input = $('[data-input]', st.root);
  let rec;
  try {
    rec = new SpeechRec();
  } catch {
    toast("Voice input isn't available in this browser.", { error: true });
    return;
  }
  rec.lang = navigator.language || 'en-US';
  rec.interimResults = true;
  rec.continuous = false; // Chrome on Android duplicates words in continuous mode
  rec.maxAlternatives = 1;
  const base = input.value.replace(/\s+$/, '');
  rec.onresult = (e) => {
    if (st.dictation !== rec || !input.isConnected) return;
    let said = '';
    for (let i = 0; i < e.results.length; i += 1) said += e.results[i][0]?.transcript || '';
    said = said.replace(/\s+/g, ' ').trim();
    input.value = (base && said ? `${base} ${said}` : base || said).slice(0, 2000);
    input.dispatchEvent(new Event('input'));
  };
  rec.onerror = (e) => {
    if (st.dictation !== rec) return;
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Voice input needs microphone permission. Allow the microphone for this app in Chrome, then try again.', { error: true });
    else if (e.error === 'network') toast('Voice input needs an internet connection on the phone.', { error: true });
    else if (e.error !== 'no-speech' && e.error !== 'aborted') toast('Voice input stopped. Try again or type it.', { error: true });
  };
  rec.onend = () => {
    if (st.dictation !== rec) return;
    st.dictation = null;
    st.stopping = false;
    syncCompose();
  };
  try {
    rec.start();
  } catch {
    toast("Couldn't start voice input. Try again.", { error: true });
    return;
  }
  st.dictation = rec;
  st.stopping = false;
  syncCompose();
}

function abortDictation() {
  const rec = st.dictation;
  if (!rec) return;
  st.dictation = null;
  st.stopping = false;
  try { rec.abort(); } catch { /* already stopped */ }
  syncCompose();
}

window.addEventListener('hashchange', abortDictation);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') abortDictation(); });

