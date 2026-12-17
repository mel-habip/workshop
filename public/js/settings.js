// Settings screen: daily goals and AI food-logging status. Units are fixed (kg, km) by design.
import { api, esc, $, toast, attempt, getSettings, updateSettings, fmtNum } from './core.js';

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

    <section class="card stack" id="ai-card">
      <h2 class="subtitle">AI food logging</h2>
      <div id="ai-body" class="stack"><p class="muted small">Checking status...</p></div>
    </section>`;

  await Promise.all([fillGoals(view), fillGym(view), fillStatus(view)]);
}

/* ---------- Gym: weekly goal and default rest (saved on tap) ---------- */

const REST_CHOICES = [60, 90, 120, 180];

async function fillGym(view) {
  const box = $('#gym-fields', view);
  const s = await attempt(() => getSettings());
  if (!s) return;
  let goal = s.weekly_goal ?? 4;
  const paint = () => {
    const rest = getSettingsSync().rest_seconds ?? 90;
    box.innerHTML = `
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

/* ---------- AI status and usage ---------- */

function formatCost(cost) {
  const n = Number(cost ?? 0);
  if (n > 0 && n < 0.01) return 'less than $0.01';
  return `$${n.toFixed(2)}`;
}

async function fillStatus(view) {
  const body = $('#ai-body', view);
  let status;
  try {
    status = await api('GET', '/api/status');
  } catch (err) {
    body.innerHTML = `<p class="small" style="color: var(--danger)">${esc(err.message)}</p>`;
    return;
  }

  const ready = status.ai_ready === true;
  const usage = status.usage ?? {};
  body.innerHTML = `
    <div class="row between">
      <span>Status</span>
      <span class="badge ${ready ? 'good' : 'bad'}">${ready ? 'Ready' : 'Not set up'}</span>
    </div>
    ${ready ? '' : `
      <p class="small muted">The API key has not been added on the server yet. Re-running install.bat on the
      laptop will ask for it.</p>`}
    <div class="row between">
      <span>Model</span>
      <span class="num small">${esc(status.model ?? 'Unknown')}</span>
    </div>
    <div class="row between">
      <span>Calls in ${esc(usage.year ?? new Date().getUTCFullYear())}</span>
      <span class="num">${esc(fmtNum(usage.calls ?? 0, 0))}</span>
    </div>
    <div class="row between">
      <span>Cost in ${esc(usage.year ?? new Date().getUTCFullYear())}</span>
      <span class="num">${esc(formatCost(usage.cost_usd))}</span>
    </div>
    <p class="small muted">Target: stay under $10 a year.</p>`;
}
