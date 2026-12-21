import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call } from './helpers/fake-env.mjs';
import { signIn, ADMIN_TOKEN } from './helpers/staff.mjs';
import { NOW } from './helpers/fixture.mjs';
import { jamaicaDay } from '../server/lib/orders.js';
import { recordHit, computeTraffic, computeCohorts, cohortWeeks, loadTraffic } from '../server/lib/traffic.js';

const V1 = '11111111-1111-4111-8111-111111111111';
const DAY = 86400000;
const at = ms => new Date(ms);
const read = async (env, key) => JSON.parse(await env.ORDERS.get(key));

test('first hit writes visitor and visit records', async () => {
  const env = makeEnv();
  const day = jamaicaDay(NOW);
  await recordHit(env, { vid: V1, page: '/', ref: 'instagram.com' }, at(NOW));
  assert.equal((await read(env, `visitor:${V1}`)).first, day);
  assert.deepEqual(await read(env, `visit:${day}:${V1}`), { views: 1, pages: { '/': 1 }, ref: 'instagram.com', first: day });
  assert.equal(env.ORDERS.store.get(`visit:${day}:${V1}`).opts.expirationTtl, 34560000);
  assert.equal(env.ORDERS.store.get(`visitor:${V1}`).opts.expirationTtl, 34560000);
});

test('second hit the same day counts views and keeps the first ref', async () => {
  const env = makeEnv();
  await recordHit(env, { vid: V1, page: '/', ref: 'instagram.com' }, at(NOW));
  await recordHit(env, { vid: V1, page: '/eras', ref: 'google.com' }, at(NOW + 1000));
  const v = await read(env, `visit:${jamaicaDay(NOW)}:${V1}`);
  assert.deepEqual([v.views, v.pages, v.ref], [2, { '/': 1, '/eras': 1 }, 'instagram.com']);
});

test('a hit with no ref stores ref as null', async () => {
  const env = makeEnv();
  await recordHit(env, { vid: V1, page: '/' }, at(NOW));
  assert.equal((await read(env, `visit:${jamaicaDay(NOW)}:${V1}`)).ref, null);
});

test('a visit on a later day keeps the original first day', async () => {
  const env = makeEnv();
  await recordHit(env, { vid: V1, page: '/' }, at(NOW));
  await recordHit(env, { vid: V1, page: '/' }, at(NOW + 2 * DAY));
  assert.equal((await read(env, `visit:${jamaicaDay(NOW + 2 * DAY)}:${V1}`)).first, jamaicaDay(NOW));
});

test('the visitor record is refreshed after 30 days, keeping first', async () => {
  const env = makeEnv();
  await recordHit(env, { vid: V1, page: '/' }, at(NOW));
  await recordHit(env, { vid: V1, page: '/' }, at(NOW + 31 * DAY));
  const r = await read(env, `visitor:${V1}`);
  assert.deepEqual([r.first, r.seen], [jamaicaDay(NOW), jamaicaDay(NOW + 31 * DAY)]);
});

test('pages caps at 50 distinct entries', async () => {
  const env = makeEnv();
  for (let i = 0; i < 55; i++) await recordHit(env, { vid: V1, page: `/product/p${i}` }, at(NOW));
  const v = await read(env, `visit:${jamaicaDay(NOW)}:${V1}`);
  assert.equal(Object.keys(v.pages).length, 50);
  assert.equal(v.views, 55);
});

test('concurrent hits on one key both count', async () => {
  const env = makeEnv();
  await Promise.all([recordHit(env, { vid: V1, page: '/' }, at(NOW)), recordHit(env, { vid: V1, page: '/eras' }, at(NOW))]);
  assert.equal((await read(env, `visit:${jamaicaDay(NOW)}:${V1}`)).views, 2);
});

const BOUNDS = { from: '2026-12-14', to: '2026-12-15', prevFrom: '2026-12-12', prevTo: '2026-12-13' };
const VISITS = [
  { day: '2026-12-14', vid: 'v1', views: 3, pages: { '/': 2, '/eras': 1 }, ref: 'instagram.com', first: '2026-12-14' },
  { day: '2026-12-14', vid: 'v2', views: 1, pages: { '/': 1 }, ref: null, first: '2026-12-10' },
  { day: '2026-12-15', vid: 'v1', views: 2, pages: { '/product/99-tee': 2 }, ref: null, first: '2026-12-14' },
  { day: '2026-12-15', vid: 'v3', views: 1, pages: { '/': 1 }, ref: 'google.com', first: '2026-12-15' },
  { day: '2026-12-12', vid: 'v4', views: 4, pages: { '/': 4 }, ref: null, first: '2026-12-12' },
  { day: '2026-12-01', vid: 'v5', views: 9, pages: { '/': 9 }, ref: null, first: '2026-12-01' }, // outside both ranges
];

test('computeTraffic totals the period and the one before', () => {
  const t = computeTraffic(VISITS, BOUNDS);
  assert.deepEqual(t.tiles, {
    visitors: 3, views: 7, returning: 2, pagesPerVisitor: 2.3,
    prev: { visitors: 1, views: 4, returning: 0, pagesPerVisitor: 4 },
  });
  assert.deepEqual(t.perDay, [{ day: '2026-12-14', visitors: 2, views: 4 }, { day: '2026-12-15', visitors: 2, views: 3 }]);
  assert.deepEqual(t.pages, [{ name: '/', views: 4 }, { name: '/product/99-tee', views: 2 }, { name: '/eras', views: 1 }]);
  assert.deepEqual(t.refs, [{ name: 'Direct', visitors: 2 }, { name: 'google.com', visitors: 1 }, { name: 'instagram.com', visitors: 1 }]);
});

test('computeTraffic caps the top lists at 10', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ day: '2026-12-14', vid: `x${i}`, views: 1, pages: { [`/product/p${i}`]: 1 }, ref: `r${i}.com`, first: '2026-12-14' }));
  const t = computeTraffic(many, BOUNDS);
  assert.equal(t.pages.length, 10);
  assert.equal(t.refs.length, 10);
});

test('computeTraffic with no visits is all zeros', () => {
  const t = computeTraffic([], BOUNDS);
  const zero = { visitors: 0, views: 0, returning: 0, pagesPerVisitor: 0 };
  assert.deepEqual(t.tiles, { ...zero, prev: zero });
  assert.deepEqual(t.perDay, [{ day: '2026-12-14', visitors: 0, views: 0 }, { day: '2026-12-15', visitors: 0, views: 0 }]);
  assert.deepEqual([t.pages, t.refs], [[], []]);
});

test('computeCohorts gives each first-visit week the share seen in later weeks', () => {
  const row = (vid, day, first) => ({ day, vid, views: 1, pages: { '/': 1 }, ref: null, first });
  const visits = [
    ...['a', 'b', 'c', 'd'].map(v => row(v, '2026-12-01', '2026-12-01')),
    row('a', '2026-12-08', '2026-12-01'), row('b', '2026-12-09', '2026-12-01'), row('b', '2026-12-10', '2026-12-01'),
    row('a', '2026-12-15', '2026-12-01'),
    row('e', '2026-12-16', '2026-12-16'),
  ];
  assert.deepEqual(computeCohorts(visits, ['2026-11-30', '2026-12-07', '2026-12-14']), [
    { week: '2026-11-30', size: 4, back: [50, 25] },
    { week: '2026-12-07', size: 0, back: [] },
    { week: '2026-12-14', size: 1, back: [] },
  ]);
});

test('cohortWeeks lists Monday days, oldest first, ending with this week', () => {
  assert.deepEqual(cohortWeeks('2026-12-21', 3), ['2026-12-07', '2026-12-14', '2026-12-21']);
  assert.deepEqual(cohortWeeks('2026-12-27', 2), ['2026-12-14', '2026-12-21']);
  assert.equal(cohortWeeks('2026-12-21').length, 8);
});

// POST /api/hit

const hit = (body, { env = makeEnv(), ip = '1.2.3.4', headers = {} } = {}) =>
  call('POST', '/api/hit', { raw: typeof body === 'string' ? body : JSON.stringify(body), env, ip, headers });
const visitKeys = env => [...env.ORDERS.store.keys()].filter(k => k.startsWith('visit:'));

test('a valid hit is stored and returns 204', async () => {
  const env = makeEnv();
  const r = await hit({ vid: V1, page: '/product/99-tee', ref: 'instagram.com' }, { env });
  assert.equal(r.status, 204);
  assert.deepEqual(visitKeys(env), [`visit:${jamaicaDay(NOW)}:${V1}`]);
});

test('hits sent as text/plain (navigator.sendBeacon) are accepted', async () => {
  const r = await hit({ vid: V1, page: '/' }, { headers: { 'Content-Type': 'text/plain' } });
  assert.equal(r.status, 204);
});

test('malformed hits are 400 invalid-hit and store nothing', async () => {
  for (const body of [
    { vid: 'not-a-uuid', page: '/' }, { vid: '11111111-1111-1111-8111-111111111111', page: '/' },
    { vid: V1, page: '/admin' }, { vid: V1, page: '/product/UPPER' }, { vid: V1, page: '/era/' + 'x'.repeat(81) },
    { vid: V1, page: '/', ref: '<script>' }, { vid: V1, page: '/', ref: 'a'.repeat(101) }, { vid: V1, page: '/', ref: 5 },
    { vid: V1, page: '/', extra: 1 }, { vid: V1 }, [], 'nope',
  ]) {
    const env = makeEnv();
    const r = await hit(body, { env });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.error.code, 'invalid-hit');
    assert.deepEqual(visitKeys(env), []);
  }
});

test('hits over 1 KB are 413', async () => {
  const r = await hit({ vid: V1, page: '/', pad: 'x'.repeat(1100) });
  assert.equal(r.status, 413);
});

test('more than 60 hits a minute from one IP are 429', async () => {
  const env = makeEnv();
  const statuses = [];
  for (let i = 0; i < 61; i++) statuses.push((await hit({ vid: V1, page: '/' }, { env })).status);
  assert.deepEqual(statuses, [...Array(60).fill(204), 429]);
});

test('bot user agents get 204 and nothing is stored', async () => {
  const env = makeEnv();
  const r = await hit({ vid: V1, page: '/' }, { env, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' } });
  assert.equal(r.status, 204);
  assert.deepEqual(visitKeys(env), []);
});

test('hits still count while the store is in maintenance', async () => {
  const env = makeEnv({ STATUS: 'maintenance' });
  const r = await hit({ vid: V1, page: '/' }, { env });
  assert.equal(r.status, 204);
});

// GET /api/inventory/traffic
const V2 = '22222222-2222-4222-8222-222222222222', V3 = '33333333-3333-4333-8333-333333333333';
const report = (env, cookie, query) => call('GET', `/api/inventory/traffic?${query}`, { env, headers: cookie ? { cookie } : {} });

test('staff of either role get the period traffic and 8 cohort weeks', async () => {
  const env = makeEnv({ ADMIN_TOKEN });
  await recordHit(env, { vid: V1, page: '/' }, at(NOW));
  await recordHit(env, { vid: V2, page: '/eras' }, at(NOW - DAY));
  await recordHit(env, { vid: V3, page: '/', ref: 'google.com' }, at(NOW - 2 * DAY));
  for (const cookie of [await signIn(env, 'viewer'), await signIn(env)]) {
    const r = await report(env, cookie, 'period=7d');
    assert.equal(r.status, 200);
    assert.equal(r.res.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual([r.json.from, r.json.to, r.json.tiles.visitors, r.json.tiles.views], ['2026-09-27', '2026-10-03', 3, 3]);
    assert.equal(r.json.perDay.length, 7);
    assert.equal(r.json.cohorts.length, 8);
    assert.equal(r.json.cohorts.at(-1).size, 3);
  }
});

test('traffic needs a staff session', async () => {
  const r = await report(makeEnv(), null, 'period=7d');
  assert.equal(r.status, 401);
});

test('a backwards custom range is 400 invalid-query', async () => {
  const env = makeEnv({ ADMIN_TOKEN });
  const r = await report(env, await signIn(env), 'period=custom&from=2026-09-10&to=2026-09-01');
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, 'invalid-query');
});

test('one IP creates at most 20 new visitors an hour; known visitors still count', async () => {
  const env = makeEnv();
  const vid = i => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`;
  for (let i = 0; i < 21; i++) assert.equal((await hit({ vid: vid(i), page: '/' }, { env })).status, 204);
  assert.equal(visitKeys(env).length, 20);
  assert.equal(env.ORDERS.store.has(`visitor:${vid(20)}`), false);
  await hit({ vid: vid(0), page: '/eras' }, { env });
  assert.equal((await read(env, `visit:${jamaicaDay(NOW)}:${vid(0)}`)).views, 2);
});

test('loadTraffic stops reading at maxRows and says the numbers are partial', async () => {
  const env = makeEnv();
  for (const v of [V1, V2, V3]) await recordHit(env, { vid: v, page: '/' }, at(NOW));
  assert.equal((await loadTraffic(env, { period: '7d', now: at(NOW) })).truncated, false);
  const capped = await loadTraffic(env, { period: '7d', now: at(NOW), maxRows: 2 });
  assert.equal(capped.truncated, true);
  assert.equal(capped.tiles.visitors, 2);
});
