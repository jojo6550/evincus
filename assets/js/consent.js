// Analytics consent. Nothing is written to storage, and no page view is sent, until the visitor presses Accept.
// A Global Privacy Control signal counts as Decline; so does storage the browser won't let us use.
const KEY = 'evincus_consent', VID = 'evincus_vid', VERSION = 1; // bump VERSION to ask everyone again

// 'yes' | 'no' | null (never asked, an older version, or unreadable).
export function readChoice(storage) {
  try {
    const r = JSON.parse(storage.getItem(KEY));
    return r?.v === VERSION && (r.choice === 'yes' || r.choice === 'no') ? r.choice : null;
  } catch { return null; }
}

// localStorage when the browser lets us write to it (Safari private mode and blocked storage throw).
function storage() {
  try {
    const s = globalThis.localStorage;
    s.setItem(`${KEY}_test`, '1');
    s.removeItem(`${KEY}_test`);
    return s;
  } catch { return null; }
}

const optedOut = () => globalThis.navigator?.globalPrivacyControl === true;

export const hasConsent = () => !optedOut() && readChoice(storage()) === 'yes';

// This browser's random analytics id, created on first use. Only called after consent.
export function visitorId() {
  const s = storage();
  let id = s?.getItem(VID);
  if (!id) { id = crypto.randomUUID(); s?.setItem(VID, id); }
  return id;
}

function save(choice) {
  const s = storage();
  s?.setItem(KEY, JSON.stringify({ v: VERSION, choice, at: new Date().toISOString() }));
  if (choice === 'no') s?.removeItem(VID);
}

function showBanner(onAccept) {
  if (document.querySelector('.consent')) return;
  const el = document.createElement('section');
  el.className = 'consent';
  el.setAttribute('role', 'region');
  el.setAttribute('aria-label', 'Analytics consent');
  el.innerHTML = '<p>We use first-party analytics to see which pages people visit. No ads, no third parties. <a href="/policies#privacy">Privacy policy</a></p>'
    + '<div class="consent__actions"><button type="button" class="btn btn--line" data-choice="no">Decline</button>'
    + '<button type="button" class="btn btn--solid" data-choice="yes">Accept</button></div>';
  el.addEventListener('click', e => {
    const choice = e.target.closest('[data-choice]')?.dataset.choice;
    if (!choice) return;
    save(choice);
    el.remove();
    document.body.classList.remove('has-consent');
    if (choice === 'yes') onAccept();
  });
  document.body.prepend(el); // first in tab order, pinned to the bottom by CSS
  document.body.classList.add('has-consent');
}

// Shows the banner when no choice is stored, and wires every [data-analytics-settings] button to ask again.
export function initConsent(onAccept) {
  const buttons = document.querySelectorAll('[data-analytics-settings]');
  if (optedOut() || !storage()) { buttons.forEach(b => { b.hidden = true; }); return; }
  buttons.forEach(b => b.addEventListener('click', () => {
    storage()?.removeItem(KEY);
    showBanner(onAccept);
  }));
  if (readChoice(storage()) === null) showBanner(onAccept);
}
