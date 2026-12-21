import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pagePath, wrapHistory } from '../assets/js/analytics.js';
import { readChoice } from '../assets/js/consent.js';

test('pagePath maps each storefront route to the page the server accepts', () => {
  const cases = [
    [['/', ''], '/'],
    [['/index.html', '#p-99-tee'], '/product/99-tee'],
    [['/', '#era-catastrophe'], '/era/catastrophe'],
    [['/', '#cart'], '/'],
    [['/', '#shop'], '/'],
    [['/products/99-tee', ''], '/product/99-tee'],
    [['/eras', ''], '/eras'],
    [['/eras.html', ''], '/eras'],
    [['/order', ''], '/order'],
    [['/newsletter.html', ''], '/newsletter'],
    [['/policies.html', '#privacy'], '/policies'],
    [['/products/UPPER', ''], null],
    [['/inventory.html', ''], null],
    [['/', '#era-' + 'x'.repeat(81)], null],
    [['/', '#p-%3Cb%3E'], null],
  ];
  for (const [[path, hash], want] of cases) assert.equal(pagePath(path, hash), want, `${path}${hash}`);
});

const storage = raw => ({ getItem: () => raw });

test('readChoice reads only a current, well-formed choice', () => {
  assert.equal(readChoice({ getItem: () => { throw new Error('blocked'); } }), null);
  assert.equal(readChoice(null), null);
  assert.equal(readChoice(storage(null)), null);
  assert.equal(readChoice(storage('{bad')), null);
  assert.equal(readChoice(storage('{"v":0,"choice":"yes"}')), null);
  assert.equal(readChoice(storage('{"v":1,"choice":"maybe"}')), null);
  assert.equal(readChoice(storage('{"v":1,"choice":"no"}')), 'no');
  assert.equal(readChoice(storage('{"v":1,"choice":"yes"}')), 'yes');
});

test('a failing page view never breaks the page navigation it wraps', () => {
  const calls = [];
  const h = { replaceState(...a) { calls.push(a); return 'ok'; }, pushState() { return 'ok'; } };
  wrapHistory(h, () => { throw new Error('no crypto.randomUUID'); });
  assert.equal(h.replaceState(null, '', '/products/99-tee'), 'ok');
  assert.equal(h.pushState(null, '', '/'), 'ok');
  assert.deepEqual(calls, [[null, '', '/products/99-tee']]);
});

test('the privacy policy says how long analytics data is kept', () => {
  const html = readFileSync(new URL('../policies.html', import.meta.url), 'utf8');
  assert.match(html, /deleted 13 months after your last visit/);
});
