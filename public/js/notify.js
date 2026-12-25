// Phone notifications: permission, push subscription, and the Notifications section in Settings.
// The server decides when to send (server/notify.js); sw.js shows them.
import { api, esc, $, $$, toast, attempt } from './core.js';

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const toBytes = (b64u) => Uint8Array.from(atob(b64u.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const sameKey = (buf, bytes) => Boolean(buf) && buf.byteLength === bytes.length && new Uint8Array(buf).every((v, i) => v === bytes[i]);

async function currentSubscription() {
  if (!supported || Notification.permission !== 'granted') return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** On start and whenever the app comes back to the front. Quiet: a failure here must not bother Mel. */
export async function checkIn() {
  try {
    const sub = await currentSubscription();
    // Sending the subscription again heals a server that lost it (for example after restoring a backup).
    if (sub) await api('POST', '/api/notify/subscribe', { subscription: sub.toJSON(), tz: tz() });
    else await api('POST', '/api/notify/seen', { tz: tz() });
  } catch (err) {
    console.warn('notify check-in failed:', err);
  }
}

async function turnOn(publicKey) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(permission === 'denied'
      ? "Notifications are blocked. Allow them for Mel's Workshop in Android Settings > Apps (or Chrome's site settings), then try again."
      : 'Notifications were not allowed.');
  }
  const reg = await navigator.serviceWorker.ready;
  const key = toBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  try {
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  } catch (err) {
    console.error(err);
    throw new Error('The phone could not set up notifications. Check its internet connection and try again.');
  }
  await api('POST', '/api/notify/subscribe', { subscription: sub.toJSON(), tz: tz() });
}

async function turnOff() {
  const sub = await currentSubscription();
  if (!sub) return;
  await api('POST', '/api/notify/unsubscribe', { endpoint: sub.endpoint });
  await sub.unsubscribe();
}

/** The Notifications section in Settings. */
export async function renderNotify(box) {
  let info;
  try {
    info = await api('GET', '/api/notify');
  } catch (err) {
    box.innerHTML = `<p class="small" style="color:var(--danger)">${esc(err.message)}</p>`;
    return;
  }
  const on = Boolean(await currentSubscription().catch(() => null));
  const p = info.prefs;
  const toggle = (key, label, timeKey) => `
    <div class="row between">
      <label class="check"><input type="checkbox" data-pref="${key}"${p[key] ? ' checked' : ''}> ${esc(label)}</label>
      ${timeKey ? `<input class="input notify-time" type="time" max="22:00" data-pref="${timeKey}" value="${esc(p[timeKey])}" aria-label="Time for: ${esc(label)}">` : ''}
    </div>`;
  const wasOpen = $('details', box)?.open;
  box.innerHTML = `
    <details class="card sec" id="sec-notify"${wasOpen ? ' open' : ''}>
      <summary><h2 class="subtitle">Notifications</h2><span class="sec-hint">${on ? 'on' : 'off'}</span></summary>
      <div class="sec-body">${!supported ? '<p class="small muted">This browser cannot show notifications. Open the app in Chrome on the phone.</p>' : !on ? `
        <p class="small muted">Badges when you unlock them, and a gentle nudge when a meal or workout may be missing. Fasted days stay quiet.</p>
        <button class="btn btn-primary btn-block" data-on>Turn on</button>` : `
        ${toggle('badges', 'Badge unlocked')}
        ${toggle('meals', 'Meals not logged', 'meals_time')}
        ${toggle('gym', 'Workouts, if 3+ days ago', 'gym_time')}
        ${toggle('away', 'App not opened for 3+ days')}
        ${toggle('fast', 'Fast reached its target')}
        ${toggle('rest', 'Rest over, when the app is not on screen')}
        <div class="dl-grid"><button class="btn" data-test>Send a test</button><button class="btn" data-off>Turn off</button></div>`}
      </div>
    </details>`;

  const click = (sel, fn) => { const b = $(sel, box); if (b) b.onclick = () => attempt(fn); };
  click('[data-on]', async () => { await turnOn(info.public_key); toast('Notifications are on'); await renderNotify(box); });
  click('[data-off]', async () => { await turnOff(); toast('Notifications are off'); await renderNotify(box); });
  click('[data-test]', async () => { await api('POST', '/api/notify/test'); toast('Sent'); });
  for (const el of $$('[data-pref]', box)) {
    el.onchange = async () => {
      const value = el.type === 'checkbox' ? el.checked : el.value;
      const saved = await attempt(() => api('PUT', '/api/notify/prefs', { [el.dataset.pref]: value }));
      if (saved) toast('Saved');
      else if (el.type === 'checkbox') el.checked = !el.checked;
    };
  }
}
