// The rules the worker follows: current text, every version, and what changed in each.
import { esc } from '../core.js';
import { load, when, back, authorName, empty } from './common.js';
import { markdown, diffHtml } from './text.js';

export async function render(body, [version]) {
  if (version) await renderVersion(body, version);
  else await renderList(body);
}

async function renderList(body) {
  const retry = () => renderList(body);
  const res = await load(body, '/api/trading/playbooks', retry);
  if (!res || !body.isConnected) return;
  const all = [...res.playbooks].sort((a, b) => b.version - a.version);
  if (!all.length) { body.innerHTML = empty('No playbook yet. It is created with the first check.'); return; }
  const cur = await load(body, `/api/trading/playbooks/${encodeURIComponent(all[0].version)}`, retry);
  if (!cur || !body.isConnected) return;
  body.innerHTML = `
    <p class="muted small">The plain-language rules the bot follows. Bigger "professor" models write it; the everyday worker may amend it.</p>
    <details class="card sec">
      <summary><h2 class="subtitle">All versions (${all.length})</h2><span class="sec-hint">now v${esc(all[0].version)}</span></summary>
      <div class="sec-body">${all.map((p) => `
        <a class="list-item t-item" href="#trade/playbook/${esc(p.version)}"><span class="grow">
          <span class="t-clamp"><b>v${esc(p.version)}</b> ${esc(p.change_note)}</span>
          <span class="muted t-meta">${esc(authorName(p.author))} · ${esc(when(p.created_at))}</span>
        </span></a>`).join('')}</div>
    </details>
    <section class="card t-md">${markdown(cur.playbook.text)}</section>`;
}

async function renderVersion(body, version) {
  const res = await load(body, `/api/trading/playbooks/${encodeURIComponent(version)}`, () => renderVersion(body, version));
  if (!res || !body.isConnected) return;
  const p = res.playbook;
  body.innerHTML = `
    ${back('#trade/playbook', 'Playbook')}
    <section class="card stack t-tight">
      <b>Version ${esc(p.version)}</b>
      <p class="muted small">${esc(authorName(p.author))} · ${esc(when(p.created_at))}</p>
      ${p.change_note ? `<p class="small t-wrap">${esc(p.change_note)}</p>` : ''}
      ${p.check_id ? `<a class="t-link small t-tap" href="#trade/check/${esc(p.check_id)}">See the check that did this &#8250;</a>` : ''}
    </section>
    ${res.previous_text != null && res.previous_text !== '' ? `<h2 class="subtitle">What changed</h2><section class="card t-listcard">${diffHtml(res.previous_text, p.text)}</section>` : ''}
    <h2 class="subtitle">Full text</h2>
    <section class="card t-md">${markdown(p.text)}</section>`;
}
