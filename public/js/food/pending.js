// An estimate that has not been logged yet. It is kept when the review sheet closes (the Back button, another tab)
// or when the answer arrives while Mel is elsewhere, so nothing has to be fixed, or analysed and paid for, twice.
// Kept on the phone: { res: { items, questions, answered }, draft: { text, image }, date, at }.
const KEY = 'food.pending';
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
let pending; // read on first use

export function getPending() {
  if (pending === undefined) {
    try { pending = JSON.parse(localStorage.getItem(KEY)); } catch { pending = null; }
  }
  if (pending && !(Date.now() - pending.at < KEEP_MS)) setPending(null);
  return pending;
}

export function setPending(value) {
  pending = value;
  try {
    if (value) localStorage.setItem(KEY, JSON.stringify(value));
    else localStorage.removeItem(KEY);
  } catch {
    // No room for the photo: keep the foods at least.
    try { localStorage.setItem(KEY, JSON.stringify({ ...value, draft: { ...value.draft, image: null } })); } catch (err) { console.error(err); }
  }
}
