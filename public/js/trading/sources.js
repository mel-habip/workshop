// Keys for data sources (write-only) and what the bot can and cannot read.
import { api, esc, $, toast, attempt, confirmSheet } from '../core.js';
import { load, day, safeUrl, empty } from './common.js';

export async function render(body) {
  const res = await load(body, '/api/trading/secrets', () => render(body));
  if (!res || !body.isConnected) return;
  body.innerHTML = `
    <p class="small muted">A saved key is never shown again. It is kept out of backups and exports.</p>
    ${res.secrets.length ? res.secrets.map((s) => {
      const url = safeUrl(s.url);
      return `
      <form class="card stack t-tight" data-name="${esc(s.name)}">
        <div class="row between"><b>${esc(s.label)}</b><span class="small ${s.set ? 't-up' : 'muted'}">${s.set ? `Key saved${s.set_at ? ` on ${esc(day(s.set_at))}` : ''}` : 'Not connected'}</span></div>
        <p class="small muted t-wrap">${esc(s.help)}</p>
        <div class="row">
          <input class="input grow" type="password" autocomplete="off" spellcheck="false" aria-label="${esc(s.label)} key" placeholder="${s.set ? 'Paste a new key to replace' : 'Paste the key'}">
          <button class="btn btn-primary" type="submit">Save</button>
        </div>
        <div class="row between">
          ${url ? `<a class="t-link small t-tap" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">Sign up at ${esc(url.hostname.replace(/^www\./, ''))} &#8599;</a>` : '<span></span>'}
          ${s.set ? '<button class="btn btn-danger" type="button" data-remove>Remove</button>' : ''}
        </div>
      </form>`;
    }).join('') : empty('No sources to set up.')}
    <section class="card stack t-tight">
      <h2 class="subtitle">What it reads</h2>
      <p class="small">It searches and reads public web pages through the AI provider's web tools. It cannot sign in anywhere, and it does not get past paywalls.</p>
    </section>`;

  for (const form of body.querySelectorAll('form[data-name]')) {
    const name = encodeURIComponent(form.dataset.name);
    const input = $('input', form);
    form.onsubmit = (e) => {
      e.preventDefault();
      attempt(async () => {
        const value = input.value.trim();
        if (!value) throw new Error('Paste a key first.');
        await api('PUT', `/api/trading/secrets/${name}`, { value });
        input.value = '';
        toast('Key saved');
        await render(body);
      });
    };
    const remove = $('[data-remove]', form);
    if (remove) remove.onclick = () => attempt(async () => {
      if (!await confirmSheet('Remove this key? The bot stops using this source until you add one again.', { confirmLabel: 'Remove' })) return;
      await api('DELETE', `/api/trading/secrets/${name}`);
      toast('Key removed');
      await render(body);
    });
  }
}
