import test from 'node:test';
import assert from 'node:assert/strict';
import { formatIn, formatPrice, initCurrency, productPrice, onCurrencyChange, currentCurrency } from '../assets/js/currency.js';

const RATES = { USD: 1, JMD: 157.2, EUR: 0.92 };
// Stand-ins for the footer <select> and the attribution link.
const el = () => ({ hidden: true, innerHTML: '', value: '', listeners: {}, addEventListener(t, fn) { this.listeners[t] = fn; } });
const memoryStorage = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m }; };

test('formatting: JMD plain, others as estimates through the USD rates, a missing rate never NaN', () => {
  assert.equal(formatIn(600000, 'JMD', {}), '$6,000.00');
  assert.equal(formatIn(786000, 'USD', { USD: 1, JMD: 157.2 }), '≈ USD 50.00');
  assert.equal(formatIn(786000, 'EUR', { USD: 1, JMD: 157.2, EUR: 0.92 }), '≈ EUR 46.00');
  assert.equal(formatIn(786000, 'JPY', { USD: 1, JMD: 157.2, JPY: 150.4 }), '≈ JPY 7,520');
  assert.equal(formatIn(5000, 'JPY', { USD: 1, JMD: 157.2 }), '$50.00', 'no JPY rate');
  assert.equal(formatIn(5000, 'USD', { USD: 1 }), '$50.00', 'no JMD rate');
  assert.equal(formatIn(5000, 'EUR', { USD: 1, JMD: 157.2, EUR: Number.NaN }), '$50.00');
});

test('init: a stored choice wins; the picker lists rated currencies; changes notify', async () => {
  const select = el(), credit = el(), storage = memoryStorage({ evincus_currency: 'EUR' });
  const seen = [];
  onCurrencyChange(code => seen.push(code));
  await initCurrency(select, credit, { load: async () => ({ base: 'USD', rates: RATES }), storage });
  assert.equal(currentCurrency(), 'EUR');
  assert.equal(select.value, 'EUR');
  assert.equal(select.hidden, false);
  assert.equal(credit.hidden, false);
  assert.deepEqual([...select.innerHTML.matchAll(/value="([A-Z]{3})"/g)].map(m => m[1]).sort(), ['EUR', 'JMD', 'USD']);
  assert.match(formatPrice(1000), /^≈ EUR/);
  select.value = 'JMD';
  select.listeners.change();
  assert.equal(storage.m.get('evincus_currency'), 'JMD');
  assert.equal(seen.at(-1), 'JMD');
});

test('init works with storage blocked, and a failed rates request leaves JMD and the picker hidden', async () => {
  const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const select = el(), credit = el();
  await initCurrency(select, credit, { load: async () => ({ base: 'USD', rates: RATES }), storage: blocked });
  assert.equal(currentCurrency(), 'USD', 'no stored choice: USD');
  assert.equal(select.value, 'USD');
  select.value = 'JMD';
  select.listeners.change();
  assert.equal(currentCurrency(), 'JMD');

  const s2 = el(), c2 = el();
  await initCurrency(s2, c2, { load: async () => { throw new Error('down'); }, storage: memoryStorage() });
  assert.equal(currentCurrency(), 'JMD');
  assert.equal(formatPrice(600000), '$6,000.00');
  assert.equal(s2.hidden, true);
  assert.equal(c2.hidden, true);

  await initCurrency(el(), el(), { load: async () => ({ base: 'USD', rates: { USD: 1, EUR: 0.92 } }), storage: memoryStorage() });
  assert.equal(currentCurrency(), 'JMD', 'no JMD rate: nothing to convert from');
});

test('product prices are JMD, estimated in other currencies', async () => {
  await initCurrency(null, null, { load: async () => ({ base: 'USD', rates: RATES }), storage: memoryStorage() });
  const p = { priceCents: 600000, compareAtCents: 786000 };
  assert.equal(productPrice(p, 'priceCents', 'JMD'), '$6,000.00');
  assert.equal(productPrice(p, 'compareAtCents', 'USD'), '≈ USD 50.00');
  assert.equal(productPrice(p, 'priceCents', 'EUR'), formatIn(600000, 'EUR', RATES));
});
