// The bot's memory: free-form notes (any kind, any JSON body) that it can revise or retire as it learns better.
// Nothing is ever overwritten silently: every change stores a full copy of the note and the reason for it.
// Error messages here are shown to the model as tool errors, so they say what to do instead.
import { tdb, tx } from './db.js';

const MAX_BODY = 8000;
const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const parse = (row) => (row ? { ...row, body: JSON.parse(row.body) } : null);
const rowOf = (id) => tdb.prepare('SELECT * FROM docs WHERE id = ?').get(Number.isInteger(Number(id)) ? Number(id) : -1);

// ---------- validation ----------

function cleanKind(v) {
  const kind = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!/^[a-z][a-z0-9_ -]{0,29}$/.test(kind)) throw new Error('kind must be a short word or two, like fact, lead or lesson (30 characters at most).');
  return kind;
}
function cleanTitle(v) {
  const title = typeof v === 'string' ? v.trim() : '';
  if (title.length < 3 || title.length > 160) throw new Error('title must be 3 to 160 characters.');
  return title;
}
function cleanBody(v) {
  const json = v === null || v === '' ? undefined : JSON.stringify(v);
  if (json === undefined) throw new Error('body is empty. Give the note some text or a JSON object.');
  if (json.length > MAX_BODY) throw new Error(`body is too long (${json.length} characters, the limit is ${MAX_BODY}). Shorten it or split it into several notes.`);
  return json;
}
function cleanConfidence(v) {
  if (v === null) return null;
  if (typeof v !== 'number' || !(v >= 0 && v <= 1)) throw new Error('confidence must be a number from 0 to 1, or null.');
  return v;
}
function cleanSource(v) {
  if (typeof v !== 'string' || v.trim().length > 500) throw new Error('source must be text of at most 500 characters.');
  return v.trim();
}
function cleanReason(v, what) {
  const reason = typeof v === 'string' ? v.trim() : '';
  if (!reason) throw new Error(`Say why the note is being ${what} (reason).`);
  return reason.slice(0, 1000);
}

// Every key and every string or number in the body, as one searchable line.
function flatten(v) {
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(flatten).filter(Boolean).join(' ');
  if (v && typeof v === 'object') return Object.entries(v).map(([k, x]) => `${k} ${flatten(x)}`.trim()).join(' ');
  return '';
}

// ---------- writing ----------

function addRevision(row, action, reason, check_id) {
  tdb.prepare(`INSERT INTO doc_revisions (doc_id, revision, at, check_id, action, reason, kind, title, body, confidence, source, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(row.id, row.revision, row.updated_at, check_id, action, reason, row.kind, row.title, row.body, row.confidence, row.source, row.status);
}

/** Creates a note, or revises the one with this id (fields left out keep their value). */
export function saveDoc({ id, kind, title, body, confidence, source, reason } = {}, check_id = null) {
  return tx(() => {
    const revising = id != null;
    const old = revising ? rowOf(id) : null;
    if (revising && !old) throw new Error(`There is no note ${id}.`);
    if (old?.status === 'retired') throw new Error(`Note ${old.id} is retired. Save a new note instead.`);
    const why = revising ? cleanReason(reason, 'revised') : typeof reason === 'string' ? reason.trim().slice(0, 1000) : '';
    // On a revise a missing field keeps its value; on a create it goes to the check, which explains what is wrong.
    const keep = (value, column, clean) => (revising && value == null ? old[column] : clean(value));
    const next = {
      kind: keep(kind, 'kind', cleanKind),
      title: keep(title, 'title', cleanTitle),
      body: keep(body, 'body', cleanBody),
      confidence: confidence === undefined ? old?.confidence ?? null : cleanConfidence(confidence),
      source: source == null ? old?.source ?? '' : cleanSource(source),
    };
    next.text = flatten(JSON.parse(next.body));

    const at = now();
    let docId;
    if (revising) {
      docId = old.id;
      tdb.prepare(`UPDATE docs SET kind = ?, title = ?, body = ?, confidence = ?, source = ?, text = ?,
        revision = revision + 1, updated_at = ?, updated_check = ? WHERE id = ?`)
        .run(...Object.values(next), at, check_id, docId);
    } else {
      docId = Number(tdb.prepare(`INSERT INTO docs (kind, title, body, confidence, source, text, created_at, updated_at, created_check, updated_check)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...Object.values(next), at, at, check_id, check_id).lastInsertRowid);
    }
    tdb.prepare('DELETE FROM docs_fts WHERE rowid = ?').run(docId);
    tdb.prepare('INSERT INTO docs_fts (rowid, title, text, kind) VALUES (?, ?, ?, ?)').run(docId, next.title, next.text, next.kind);

    const action = revising ? 'revise' : 'create';
    const row = rowOf(docId);
    addRevision(row, action, why, check_id);
    return { doc: parse(row), action };
  });
}

/** Marks a note as no longer believed. It stays readable, with its history. */
export function retireDoc(id, reason, check_id = null) {
  return tx(() => {
    const old = rowOf(id);
    if (!old) throw new Error(`There is no note ${id}.`);
    if (old.status === 'retired') throw new Error(`Note ${old.id} is already retired.`);
    const why = cleanReason(reason, 'retired');
    tdb.prepare(`UPDATE docs SET status = 'retired', revision = revision + 1, updated_at = ?, updated_check = ? WHERE id = ?`).run(now(), check_id, old.id);
    const row = rowOf(old.id);
    addRevision(row, 'retire', why, check_id);
    return parse(row);
  });
}

// ---------- reading ----------

export function getDoc(id) {
  const row = rowOf(id);
  if (!row) return null;
  const revisions = tdb.prepare('SELECT * FROM doc_revisions WHERE doc_id = ? ORDER BY revision DESC').all(row.id).map(parse);
  return { doc: parse(row), revisions };
}

/** status: 'active' | 'retired' | 'all'. With q: best match first. Without: most recently updated first. */
export function searchDocs({ q, kind, status = 'active', limit = 20, offset = 0 } = {}) {
  let from = 'docs d';
  let order = 'd.updated_at DESC, d.id DESC';
  const where = [];
  const args = [];
  if (typeof q === 'string' && q.trim()) {
    // Only letters and digits get through, each word quoted, so nothing in q can act as FTS5 query syntax.
    const words = (q.match(/[\p{L}\p{N}]+/gu) || []).slice(0, 16);
    if (!words.length) return { docs: [], total: 0 };
    from = 'docs_fts JOIN docs d ON d.id = docs_fts.rowid';
    order = `bm25(docs_fts), ${order}`;
    where.push('docs_fts MATCH ?');
    args.push(words.map((w) => `"${w}"*`).join(' OR '));
  }
  if (kind) { where.push('d.kind = ?'); args.push(String(kind).trim().toLowerCase()); }
  if (status && status !== 'all') { where.push('d.status = ?'); args.push(String(status)); }
  const sql = `FROM ${from}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
  const lim = Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 20));
  const off = Math.max(0, Math.trunc(Number(offset)) || 0);
  return {
    docs: tdb.prepare(`SELECT d.* ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, lim, off).map(parse),
    total: tdb.prepare(`SELECT COUNT(*) AS n ${sql}`).get(...args).n,
  };
}

export function kindCounts() {
  return tdb.prepare(`SELECT kind, COUNT(*) AS count FROM docs WHERE status = 'active' GROUP BY kind ORDER BY count DESC, kind`).all().map((r) => ({ ...r }));
}

/** Warnings and lessons the worker should see on every check. */
export function standingNotes(limit = 20) {
  return tdb.prepare(`SELECT * FROM docs WHERE status = 'active' AND kind IN ('warning', 'lesson') ORDER BY updated_at DESC, id DESC LIMIT ?`).all(limit).map(parse);
}
