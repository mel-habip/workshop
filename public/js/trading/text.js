// A tiny safe renderer for the playbook's markdown-ish text, and a line diff. Text is escaped before any markup is added.
import { esc } from '../core.js';

const inline = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');

export function markdown(text) {
  const out = [];
  let para = [];
  let list = null; // { tag, items }
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`);
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`);
    para = [];
    list = null;
  };
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const h = line.match(/^(#{1,4})\s+(.*)/);
    const li = line.match(/^\s*(?:([-*•])|\d+[.)])\s+(.*)/);
    if (!line.trim()) flush();
    else if (h) { flush(); out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`); }
    else if (li) {
      const tag = li[1] ? 'ul' : 'ol';
      if (para.length || (list && list.tag !== tag)) flush();
      list ??= { tag, items: [] };
      list.items.push(li[2]);
    } else if (list && /^\s+/.test(line)) list.items[list.items.length - 1] += ` ${line.trim()}`;
    else { if (list) flush(); para.push(line.trim()); }
  }
  flush();
  return out.join('');
}

/** Longest-common-subsequence line diff -> [{ t: ' ' | '+' | '-', s }]. */
export function diffLines(before, after) {
  const a = String(before ?? '').split(/\r?\n/);
  const b = String(after ?? '').split(/\r?\n/);
  const n = a.length, m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { out.push({ t: ' ', s: a[i] }); i++; j++; }
    else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) out.push({ t: '-', s: a[i++] });
    else out.push({ t: '+', s: b[j++] });
  }
  return out;
}

/** Diff as HTML: changes with one line of context, long unchanged runs folded. */
export function diffHtml(before, after) {
  const d = diffLines(before, after);
  if (!d.some((l) => l.t !== ' ')) return '<p class="muted small">The text did not change.</p>';
  const keep = d.map((l, i) => l.t !== ' ' || (d[i - 1] && d[i - 1].t !== ' ') || (d[i + 1] && d[i + 1].t !== ' '));
  const out = [];
  let skipped = 0;
  const fold = () => { if (skipped) out.push(`<div class="t-fold">${skipped} unchanged line${skipped === 1 ? '' : 's'}</div>`); skipped = 0; };
  d.forEach((l, i) => {
    if (!keep[i]) { skipped++; return; }
    fold();
    const cls = l.t === '+' ? 'add' : l.t === '-' ? 'del' : 'same';
    out.push(`<div class="${cls}"><span>${l.t === ' ' ? '' : l.t}</span>${esc(l.s) || '&nbsp;'}</div>`);
  });
  fold();
  return `<div class="t-diff">${out.join('')}</div>`;
}
