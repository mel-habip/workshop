// Settings screen: daily goals, units, and AI food-logging status.
import { api, esc, $, toast, attempt, getSettings, updateSettings, fmtNum } from './core.js';

const GOALS = [
  { key: 'goal_calories', label: 'Calories (kcal)' },
  { key: 'goal_protein', label: 'Protein (g)' },
  { key: 'goal_carbs', label: 'Carbs (g)' },
  { key: 'goal_fat', label: 'Fat (g)' },
];

const UNITS = [
  { key: 'weight_unit', title: 'Weight', options: [['lb', 'lb'], ['kg', 'kg']] },
  { key: 'distance_unit', title: 'Distance', options: [['km', 'km'], ['mi', 'mi']] },
];

export async function render(view) {
  view.innerHTML = `
    <h1 class="title">Settings</h1>

    <section class="card stack" id="goals-card">
      <h2 class="subtitle">Daily goals</h2>
      <div class="stack" id="goal-fields"></div>
      <button class="btn btn-primary btn-block" id="save-goals">Save goals</button>
    </section>

    <section class="card stack" id="units-card">
      <h2 class="subtitle">Units</h2>
      ${UNITS.map((u) => `
        <div class="stack">
          <span class="small muted">${esc(u.title)}</span>
          <div class="chips" role="group" aria-label="${esc(u.title)} unit" data-unit-group="${esc(u.key)}"></div>
        </div>`).join('')}
    </section>

    <section class="card stack" id="ai-card">
      <h2 class="subtitle">AI food logging</h2>
      <div id="ai-body" class="stack"><p class="muted small">Checking status...</p></div>
    </section>`;

  await Promise.all([fillGoals(view), fillUnits(view), fillStatus(view)]);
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

/* ---------- Units ---------- */

async function fillUnits(view) {
  const settings = await attempt(() => getSettings());
  for (const u of UNITS) {
    const group = $(`[data-unit-group="${u.key}"]`, view);
    const current = settings?.[u.key];
    group.innerHTML = u.options.map(([value, label]) => `
      <button class="chip${value === current ? ' active' : ''}" data-value="${esc(value)}"
              aria-pressed="${value === current}">${esc(label)}</button>`).join('');

    for (const btn of group.querySelectorAll('.chip')) {
      btn.onclick = async () => {
        const saved = await attempt(() => updateSettings({ [u.key]: btn.dataset.value }));
        if (!saved) return;
        for (const b of group.querySelectorAll('.chip')) {
          const on = b.dataset.value === saved[u.key];
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        }
        toast('Saved');
      };
    }
  }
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
