// Prices in the visitor's currency, as estimates. Prices, checkout, WiPay, receipts and policies are in JMD (CURRENCY).
// Rates are per USD, so a JMD amount converts through USD.
import { money, CURRENCY } from '../../data/catalog.js';

const KEY = 'evincus_currency';
let rates = {};
let code = CURRENCY;
const listeners = new Set();

const ok = v => typeof v === 'number' && Number.isFinite(v) && v > 0;
const rated = (c, r) => c === CURRENCY || (ok(r[c]) && ok(r[CURRENCY]));

const digits = c => { try { return new Intl.NumberFormat('en', { style: 'currency', currency: c }).resolvedOptions().maximumFractionDigits; } catch { return 2; } };

export function formatIn(cents, c, r, locale = 'en') {
  if (c === CURRENCY || !rated(c, r)) return money(cents);
  const d = digits(c);
  return `≈ ${c} ${new Intl.NumberFormat(locale, { minimumFractionDigits: d, maximumFractionDigits: d }).format((cents / 100) / r[CURRENCY] * r[c])}`;
}

export const formatPrice = cents => formatIn(cents, code, rates);
// A product price (`field` priceCents or compareAtCents) in the chosen currency.
export const productPrice = (p, field, c = code, locale = 'en') => formatIn(p[field], c, rates, locale);
export const currentCurrency = () => code;
export const onCurrencyChange = fn => { listeners.add(fn); };
const choose = c => { code = c; listeners.forEach(fn => fn(c)); };

const read = storage => { try { return storage?.getItem(KEY) ?? null; } catch { return null; } };
const write = (storage, c) => { try { storage?.setItem(KEY, c); } catch { /* storage blocked: the choice lasts this page */ } };
const defaultStorage = () => { try { return globalThis.localStorage; } catch { return null; } };

// Loads the rates and shows the picker. Without rates it stays hidden and every price is JMD.
export async function initCurrency(select, credit, {
  load = async () => (await import('./api.js')).api('GET', '/api/currencies'),
  storage = defaultStorage(),
} = {}) {
  rates = {};
  code = CURRENCY;
  let data;
  try { data = await load(); } catch { return; }
  rates = Object.fromEntries(Object.entries(data?.rates ?? {}).filter(([, r]) => ok(r)));
  const codes = Object.keys(rates).filter(c => rated(c, rates));
  if (codes.length < 2) return;
  const stored = read(storage);
  const start = stored && rated(stored, rates) ? stored : rated('USD', rates) ? 'USD' : CURRENCY; // first visit: USD until the visitor picks
  if (select) {
    let names;
    try { names = new Intl.DisplayNames(undefined, { type: 'currency' }); } catch { names = null; }
    select.innerHTML = codes.map(c => [c, names?.of(c) ?? c]).sort((a, b) => a[1].localeCompare(b[1]))
      .map(([c, name]) => `<option value="${c}">${c} · ${name.replace(/[&<>"]/g, '')}</option>`).join('');
    select.value = start;
    select.hidden = false;
    select.addEventListener('change', () => { write(storage, select.value); choose(select.value); });
  }
  if (credit) credit.hidden = false;
  if (start !== CURRENCY) choose(start);
}
