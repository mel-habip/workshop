// Settings screen: daily goals, gym settings and weight units, AI usage and data. Food is in grams, distance in km.
import { api, esc, $, $$, toast, attempt, getSettings, updateSettings, fmtNum, openSheet, closeSheet, todayStr } from './core.js';
import { renderNotify } from './notify.js';

const GOALS = [
  { key: 'goal_calories', label: 'Calories (kcal)' },
  { key: 'goal_protein', label: 'Protein (g)' },
  { key: 'goal_carbs', label: 'Carbs (g)' },
  { key: 'goal_fat', label: 'Fat (g)' },
];

export async function render(view) {
  view.innerHTML = `
    <h1 class="title">Settings</h1>

    <section class="card stack" id="goals-card">
      <h2 class="subtitle">Daily goals</h2>
      <div id="goal-fields" style="display:grid;grid-template-columns:1fr 1fr;gap:var(--s2) var(--s3)"></div>
      <button class="btn btn-primary btn-block" id="save-goals">Save goals</button>
    </section>

    <section class="card stack" id="gym-card">
      <h2 class="subtitle">Gym</h2>
      <div id="gym-fields" class="stack"></div>
    </section>

    <div id="notify"></div>

    <div id="admin" class="stack"><p class="muted small">Loading...</p></div>`;

  await Promise.all([fillGoals(view), fillGym(view), renderNotify($('#notify', view)), fillAdmin($('#admin', view))]);
}

/* ---------- Gym: weekly goal and default rest (saved on tap) ---------- */

const REST_CHOICES = [60, 90, 120, 180];
const UNIT_ROWS = [['weight_unit', 'Gym weights'], ['body_unit', 'Body weight']];

async function fillGym(view) {
  const box = $('#gym-fields', view);
  const s = await attempt(() => getSettings());
  if (!s) return;
  let goal = s.weekly_goal ?? 4;
  const paint = () => {
    const rest = getSettingsSync().rest_seconds ?? 90;
    box.innerHTML = `
      ${UNIT_ROWS.map(([key, label]) => `<div class="row between">
        <span>${label}</span>
        <span class="row" style="gap:var(--s2)">${['kg', 'lb'].map((u) => `
          <button class="chip${latest[key] === u ? ' active' : ''}" data-unit="${key}:${u}" aria-pressed="${latest[key] === u}">${u}</button>`).join('')}</span>
      </div>`).join('')}
      <div class="row between">
        <span>Workouts per week</span>
        <span class="row" style="gap:var(--s2)">
          <button class="btn btn-icon" data-goal="-1" aria-label="Fewer" ${goal <= 1 ? 'disabled' : ''}>−</button>
          <span class="num" style="min-width:24px;text-align:center;font-weight:700;font-size:18px">${esc(goal)}</span>
          <button class="btn btn-icon" data-goal="1" aria-label="More" ${goal >= 14 ? 'disabled' : ''}>+</button>
        </span>
      </div>
      <div class="row between wrap" style="gap:var(--s2)">
        <span>Default rest</span>
        <span class="row" style="gap:var(--s1)">${REST_CHOICES.map((r) => `
          <button class="chip${r === rest ? ' active' : ''}" data-rest="${r}">${r}s</button>`).join('')}</span>
      </div>`;
    for (const b of box.querySelectorAll('[data-goal]')) {
      b.onclick = () => attempt(async () => {
        goal = Math.min(14, Math.max(1, goal + Number(b.dataset.goal)));
        latest = await updateSettings({ weekly_goal: goal });
        paint();
      });
    }
    for (const b of box.querySelectorAll('[data-unit]')) {
      b.onclick = () => attempt(async () => {
        const [key, value] = b.dataset.unit.split(':');
        latest = await updateSettings({ [key]: value });
        paint();
        toast('Saved');
      });
    }
    for (const b of box.querySelectorAll('[data-rest]')) {
      b.onclick = () => attempt(async () => {
        latest = await updateSettings({ rest_seconds: Number(b.dataset.rest) });
        paint();
        toast('Saved');
      });
    }
  };
  let latest = s;
  const getSettingsSync = () => latest;
  paint();
}

/* ---------- Daily goals ---------- */

async function fillGoals(view) {
  const settings = await attempt(() => getSettings());
  const fields = $('#goal-fields', view);
  fields.innerHTML = GOALS.map((g) => `
    <label class="field">
      <span>${esc(g.label)}</span>
      <input class="input" type="number" inputmode="numeric" min="0" step="any" data-goal="${esc(g.key)}"
             value="${esc(settings?.[g.key] ?? '')}">
    </label>`).join('');

  $('#save-goals', view).onclick = () => attempt(async () => {
    const patch = {};
    for (const g of GOALS) {
      const raw = $(`[data-goal="${g.key}"]`, view).value.trim();
      if (raw === '') throw new Error(`Enter a value for ${g.label.toLowerCase()}.`);
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) throw new Error(`${g.label} must be 0 or more.`);
      patch[g.key] = n;
    }
    await updateSettings(patch);
    toast('Saved');
  });
}

/* ---------- Analytics, data, backups, clean-up, about ---------- */

/** Money with fractions of a cent handled: fine=true shows "$0.0003", otherwise "less than $0.01". */
function usd(n, fine = false) {
  n = Number(n ?? 0);
  if (n === 0) return '$0.00';
  if (n >= 0.01) return `$${n.toFixed(2)}`;
  if (fine) return n < 0.0001 ? 'under $0.0001' : `$${n.toFixed(4)}`;
  return 'less than $0.01';
}

function bytes(n) {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

function when(iso) {
  return iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never';
}
function duration(s) {
  if (s < 90) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 90) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
}
const MONTH_INITIALS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

const section = (id, title, hint, body, open = false) => `
  <details class="card sec" id="${id}"${open ? ' open' : ''}>
    <summary><h2 class="subtitle">${esc(title)}</h2><span class="sec-hint">${esc(hint)}</span></summary>
    <div class="sec-body">${body}</div>
  </details>`;

const kv = (rows) => `<dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
const stat = (n, label) => `<div class="stat"><b>${esc(n)}</b><span>${esc(label)}</span></div>`;

async function fillAdmin(root) {
  let o;
  try {
    o = await api('GET', '/api/admin/overview');
  } catch (err) {
    root.innerHTML = `<p class="small" style="color: var(--danger)">${esc(err.message)}</p>`;
    return;
  }
  // Keep which sections the user opened across repaints.
  const opened = new Set($$('details[open]', root).map((d) => d.id));
  const first = root.dataset.painted !== '1';
  root.dataset.painted = '1';
  const isOpen = (id) => (first ? id === 'sec-ai' : opened.has(id));

  const u = o.usage;
  const d = o.data;
  const b = o.backups;
  const a = o.about;
  const pct = u.month.budget_usd > 0 ? Math.min(100, (u.month.cost_usd / u.month.budget_usd) * 100) : 100;
  const barColor = pct >= 100 ? 'var(--danger)' : pct >= 75 ? 'var(--warn)' : 'var(--accent)';
  const maxCost = Math.max(...u.months.map((m) => m.cost_usd), 1e-9);
  const curKey = u.month.key;

  const ai = `
    <div class="row between"><span>${esc(new Date(`${curKey}-15T12:00:00`).toLocaleDateString(undefined, { month: 'long' }))}: ${esc(u.month.calls)} ${u.month.calls === 1 ? 'call' : 'calls'}, ${esc(usd(u.month.cost_usd))}</span>
      <span class="budget-row"><span class="muted small">of $</span>
        <input class="input num" id="budget" type="number" inputmode="decimal" min="0" step="0.05" value="${esc(u.month.budget_usd)}" aria-label="Monthly AI budget in dollars">
        <button class="btn" id="save-budget">Save</button></span></div>
    <div class="bar" style="--pct:${pct};--bar-color:${barColor}"><i></i></div>
    ${pct >= 100 ? `<p class="small" style="color:var(--danger)">Budget used up: AI food logging is paused until next month or a higher budget. Manual logging still works.</p>` : ''}
    <div class="months" role="img" aria-label="AI cost by month, last 12 months">${u.months.map((m) => `
      <div class="${m.month === curKey ? 'now' : ''}" title="${esc(m.month)}: ${esc(usd(m.cost_usd))}, ${esc(m.calls)} calls"><i style="--pct:${(m.cost_usd / maxCost) * 100}"></i></div>`).join('')}</div>
    <div class="month-labels">${u.months.map((m) => `<span>${MONTH_INITIALS[Number(m.month.slice(5)) - 1]}</span>`).join('')}</div>
    ${kv([
      ['Average per analysis', u.total_calls ? usd(u.avg_cost_usd, true) : 'no calls yet'],
      [`${u.year.year} so far`, `${usd(u.year.cost_usd)}, ${fmtNum(u.year.calls, 0)} calls`],
      [`${u.year.year} projected`, `${usd(u.year.projected_usd)} (goal: under $10)`],
      ['Status', a.ai_key_set ? `Ready, ${a.model}` : 'No API key on the server'],
    ])}`;

  const data = `
    <div class="stats">
      ${stat(fmtNum(d.food_entries, 0), 'food entries')}${stat(fmtNum(d.days_logged, 0), 'days logged')}${stat(fmtNum(d.fasted_days, 0), 'fasted days')}${stat(fmtNum(d.timed_fasts, 0), 'timed fasts')}
      ${stat(fmtNum(d.workouts, 0), 'workouts')}${stat(fmtNum(d.sets, 0), 'sets')}${stat(fmtNum(d.exercises, 0), 'exercises')}
      ${stat(fmtNum(d.routines, 0), 'routines')}${stat(fmtNum(d.body_weight_entries, 0), 'weigh-ins')}${stat(fmtNum(d.photos, 0), 'photos')}
    </div>
    ${kv([
      ['First entry', d.first_entry ?? 'none yet'],
      ['Database', bytes(d.db_bytes)],
      ['Photos folder', `${bytes(d.photos_bytes)} (${d.photo_files} files)`],
    ])}`;

  const backups = `
    ${kv([
      ['Last backup', when(b.last_at)],
      ['Backups kept', `${b.count} (newest ${b.keep} daily), ${bytes(b.total_bytes)}`],
      ['Meal photos', `${b.photo_files} saved, ${b.photo_extra_bytes ? `${bytes(b.photo_extra_bytes)} extra` : 'no extra space'}`],
    ])}
    <p class="small muted">The laptop makes one each day, photos included. Deleted photos stay in it for ${b.keep} days. Backups are on the laptop's own disk, so they don't help if the disk breaks.</p>
    <button class="btn btn-block" id="backup-now">Back up now</button>
    <div class="dl-grid">
      <a class="btn" href="/api/export/food.csv" download>Food CSV</a>
      <a class="btn" href="/api/export/workouts.csv" download>Workouts CSV</a>
      <a class="btn" href="/api/export/bodyweight.csv" download>Body weight CSV</a>
      <a class="btn" href="/api/export/database" download>Database file</a>
    </div>`;

  const today = todayStr();
  const cleanup = `
    <p class="small muted">Delete a date range for good. A backup is taken automatically first, so the space photos took comes back after ${b.keep} days.</p>
    <div class="range">
      <label class="field"><span>From</span><input class="input" type="date" id="cl-from" max="${today}"></label>
      <label class="field"><span>To</span><input class="input" type="date" id="cl-to" max="${today}"></label>
    </div>
    <label class="check"><input type="checkbox" id="cl-food" checked> Food entries (and their photos)</label>
    <label class="check"><input type="checkbox" id="cl-workouts" checked> Workouts and sets</label>
    <label class="check"><input type="checkbox" id="cl-fasted"> Fasts (day marks and timed)</label>
    <button class="btn btn-danger btn-block" id="cl-preview">Preview</button>
    <div id="cl-result" class="stack"></div>`;

  const about = kv([
    ['App version', a.version],
    ['Node', a.node],
    ['Server up for', duration(a.uptime_s)],
    ['Started', when(a.started_at)],
    ['AI model', a.model],
    ['API key', a.ai_key_set ? 'configured' : 'not set'],
  ]) + '<div class="stack" data-update></div>';

  root.innerHTML = [
    section('sec-system', 'Laptop', '', '<div class="sec-stack" data-system><p class="muted small">Loading...</p></div>', isOpen('sec-system')),
    section('sec-ai', 'AI usage', `${usd(u.month.cost_usd)} of ${usd(u.month.budget_usd)} this month`, ai, isOpen('sec-ai')),
    section('sec-data', 'Data', `${fmtNum(d.food_entries, 0)} meals, ${fmtNum(d.workouts, 0)} workouts`, data, isOpen('sec-data')),
    section('sec-backup', 'Backups & export', `last ${when(b.last_at)}`, backups, isOpen('sec-backup')),
    section('sec-clean', 'Clean-up', '', cleanup, isOpen('sec-clean')),
    section('sec-about', 'About', `v${a.version}`, about, isOpen('sec-about')),
  ].join('');

  const refresh = () => fillAdmin(root);
  wireUpdate($('[data-update]', root), a.version);
  watchSystem(root, d.photo_files ? d.photos_bytes / d.photo_files : 0);

  $('#save-budget', root).onclick = () => attempt(async () => {
    const v = Number($('#budget', root).value);
    if ($('#budget', root).value.trim() === '' || !Number.isFinite(v) || v < 0) throw new Error('Enter a budget of $0 or more.');
    await updateSettings({ ai_budget_month: v });
    toast('Budget saved');
    await refresh();
  });

  $('#backup-now', root).onclick = () => attempt(async () => {
    await api('PUT', '/api/admin/backup');
    toast('Backup saved');
    await refresh();
  });

  wireCleanup(root, refresh);
}

/* ---------- Update button (server/update.js; Fedora only) ---------- */

const UPDATE_POLL_MS = 3000;
const UPDATE_STARTED = 'update.started'; // sessionStorage: an update started from this screen, to report its result once

async function wireUpdate(box, version) {
  const paint = (u) => {
    if (!u.available) { box.innerHTML = '<p class="small muted">To update, run the updater on the laptop.</p>'; return; }
    const busy = u.state === 'waiting' || u.state === 'running';
    const failed = u.state === 'failed';
    box.innerHTML = `
      ${failed ? `<div class="warnbox">${esc(u.message || 'The update did not work.')}</div>` : ''}
      <button class="btn btn-block" data-go ${busy ? 'disabled' : ''}>${busy ? '<span class="spinner"></span> Updating...' : failed ? 'Try again' : 'Update now'}</button>
      <p class="small muted">${busy ? 'This takes a minute or two. The app stops for a moment in between.' : 'Installs the newest version and restarts the app.'}</p>`;
    $('[data-go]', box).onclick = async () => {
      const started = await attempt(() => api('POST', '/api/admin/update'));
      if (!started) return;
      sessionStorage.setItem(UPDATE_STARTED, version);
      paint(started);
      follow();
    };
  };
  const finish = (u) => {
    const from = sessionStorage.getItem(UPDATE_STARTED);
    if (from === null || (u.state !== 'done' && u.state !== 'failed')) return;
    sessionStorage.removeItem(UPDATE_STARTED);
    if (u.state === 'failed') { toast('The update did not work.', { error: true }); return; }
    toast(u.version === from ? u.message || 'Done.' : `Updated to v${u.version}`);
    if (u.version !== from) setTimeout(() => location.reload(), 1500); // load the new screens
  };
  async function follow() {
    while (box.isConnected) {
      await new Promise((resolve) => { setTimeout(resolve, UPDATE_POLL_MS); });
      let u;
      try { u = await api('GET', '/api/admin/update'); } catch { continue; } // the app is restarting
      if (!box.isConnected) return;
      if (u.state === 'waiting' || u.state === 'running') continue;
      paint(u);
      finish(u);
      return;
    }
  }
  let u;
  try { u = await api('GET', '/api/admin/update'); } catch { return; }
  // An old failure is not news: show it only right after an update from this screen.
  if (u.state === 'failed' && sessionStorage.getItem(UPDATE_STARTED) === null) u.state = 'idle';
  paint(u);
  if (u.state === 'waiting' || u.state === 'running') follow();
  else finish(u);
}

/* ---------- Laptop: storage, memory, CPU ---------- */

const SYSTEM_EVERY_MS = 5000;

/** Fill the Laptop section now, then keep it live while it is open and on screen. */
function watchSystem(root, avgPhotoBytes) {
  const sec = $('#sec-system', root);
  let first = true;
  let loading = false;
  const load = async () => {
    if (loading) return;
    loading = true;
    try {
      const s = await api('GET', '/api/admin/system');
      paintSystem(sec, s, avgPhotoBytes);
      if (first && s.disk?.low) sec.open = true;
      first = false;
    } catch (err) {
      $('[data-system]', sec).innerHTML = `<p class="small" style="color:var(--danger)">${esc(err.message)}</p>`;
    } finally {
      loading = false;
    }
  };
  load();
  sec.addEventListener('toggle', () => { if (sec.open) load(); });
  const timer = setInterval(() => {
    if (!sec.isConnected) clearInterval(timer);
    else if (sec.open && document.visibilityState === 'visible') load();
  }, SYSTEM_EVERY_MS);
}

function paintSystem(sec, { disk, memory, cpu }, avgPhotoBytes) {
  const meter = (label, text, pct, color) => `
    <div class="meter">
      <div class="row between"><span>${esc(label)}</span><span class="num">${esc(text)}</span></div>
      <div class="bar" style="--pct:${pct};--bar-color:${color}"><i></i></div>
    </div>`;
  const level = (pct) => (pct >= 90 ? 'var(--danger)' : pct >= 75 ? 'var(--warn)' : 'var(--accent)');
  const memUsed = memory.total_bytes - memory.free_bytes;
  const memPct = (memUsed / memory.total_bytes) * 100;
  const diskPct = disk ? (disk.used_bytes / disk.total_bytes) * 100 : 0;
  const room = disk && avgPhotoBytes ? Math.floor(Math.max(0, disk.free_bytes - disk.low_bytes) / avgPhotoBytes) : 0;

  const hint = $('.sec-hint', sec);
  hint.textContent = disk ? `${bytes(disk.free_bytes)} free${disk.low ? ', low' : ''}` : '';
  hint.style.color = disk?.low ? 'var(--danger)' : '';
  $('[data-system]', sec).innerHTML = `
    ${disk?.low ? `<div class="warnbox">Storage is low: ${esc(bytes(disk.free_bytes))} left. If it fills up, the app can't save photos, meals or backups. Free up space on the laptop, or delete old entries under Clean-up (their photos are kept in the backup for 14 more days).</div>` : ''}
    ${disk
      ? meter('Storage', `${bytes(disk.free_bytes)} free of ${bytes(disk.total_bytes)}`, diskPct, disk.low ? 'var(--danger)' : level(diskPct))
      : '<p class="small muted">Storage could not be read.</p>'}
    ${room ? `<p class="small muted">Room for about ${esc(room.toLocaleString())} more photos before the low-storage warning.</p>` : ''}
    ${meter('Memory', `${bytes(memUsed)} of ${bytes(memory.total_bytes)} used`, memPct, level(memPct))}
    ${meter('CPU', `${cpu.percent}% of ${cpu.cores} ${cpu.cores === 1 ? 'core' : 'cores'}`, cpu.percent, level(cpu.percent))}`;
}

function wireCleanup(root, refresh) {
  const out = $('#cl-result', root);
  const read = () => {
    const from = $('#cl-from', root).value;
    const to = $('#cl-to', root).value;
    if (!from || !to) throw new Error('Pick a start and an end date.');
    const body = {
      from, to,
      food: $('#cl-food', root).checked,
      workouts: $('#cl-workouts', root).checked,
      fasted: $('#cl-fasted', root).checked,
    };
    if (!body.food && !body.workouts && !body.fasted) throw new Error('Tick what to delete.');
    return body;
  };
  const plural = (n, one, many) => `${fmtNum(n, 0)} ${n === 1 ? one : many}`;

  $('#cl-preview', root).onclick = () => attempt(async () => {
    const body = read();
    const p = await api('POST', '/api/admin/cleanup/preview', body);
    const parts = [];
    if (body.food) parts.push(plural(p.food_entries, 'food entry', 'food entries'));
    if (body.workouts) parts.push(`${plural(p.workouts, 'workout', 'workouts')} (${plural(p.sets, 'set', 'sets')})`);
    if (body.fasted) parts.push(plural(p.fasted_days, 'fasted-day mark', 'fasted-day marks'), plural(p.timed_fasts, 'timed fast', 'timed fasts'));
    const extra = body.food && p.photos ? ` and ${plural(p.photos, 'photo', 'photos')}` : '';
    const nothing = !p.food_entries && !p.workouts && !p.fasted_days && !p.timed_fasts;
    out.innerHTML = `
      <div class="${nothing ? 'muted small' : 'warnbox'}">${nothing ? 'Nothing in that range.' : `This will delete ${esc(parts.join(' and '))}${esc(extra)}.`}</div>
      ${nothing ? '' : '<button class="btn btn-danger btn-block" id="cl-go">Delete...</button>'}`;
    const go = $('#cl-go', out);
    if (go) go.onclick = () => confirmDelete(body, parts.join(' and ') + extra, refresh);
  });
  // Any change to the inputs invalidates the preview.
  for (const el of $$('input', $('#sec-clean', root))) el.addEventListener('input', () => { out.innerHTML = ''; });
}

function confirmDelete(body, summary, refresh) {
  const sheet = openSheet(`
    <h2 class="title">Delete for good?</h2>
    <p>This will delete ${esc(summary)} from ${esc(body.from)} to ${esc(body.to)}. A backup is taken first, but there is no undo in the app.</p>
    <label class="field"><span>Type DELETE to confirm</span>
      <input class="input" id="del-word" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>
    <div class="row">
      <button class="btn grow" data-no>Cancel</button>
      <button class="btn grow btn-danger" data-yes disabled>Delete</button>
    </div>`);
  const word = $('#del-word', sheet);
  const yes = $('[data-yes]', sheet);
  word.oninput = () => { yes.disabled = word.value !== 'DELETE'; };
  $('[data-no]', sheet).onclick = closeSheet;
  yes.onclick = () => attempt(async () => {
    const r = await api('POST', '/api/admin/cleanup', { ...body, confirm: word.value });
    closeSheet();
    toast(`Deleted. Safety backup: ${r.backup}`);
    await refresh();
  });
}
