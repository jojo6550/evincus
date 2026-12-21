import test from 'node:test';
import assert from 'node:assert/strict';
import { trafficHtml, cellLevel } from '../assets/js/inventory-traffic.js';
import { barChart, bucketed, niceCount } from '../assets/js/inventory-chart.js';

const zero = { visitors: 0, views: 0, returning: 0, pagesPerVisitor: 0 };
const DATA = {
  tiles: { visitors: 4, views: 10, returning: 1, pagesPerVisitor: 2.5, prev: { visitors: 2, views: 5, returning: 0, pagesPerVisitor: 2.5 } },
  perDay: [{ day: '2026-12-14', visitors: 3, views: 6 }, { day: '2026-12-15', visitors: 2, views: 4 }],
  pages: [{ name: '/product/99-tee', views: 6 }, { name: '/', views: 4 }],
  refs: [{ name: 'a<b', visitors: 2 }, { name: 'Direct', visitors: 2 }],
  cohorts: [{ week: '2026-12-07', size: 4, back: [50] }, { week: '2026-12-14', size: 0, back: [] }],
};

test('trafficHtml shows the four tiles', () => {
  const html = trafficHtml(DATA);
  for (const label of ['Visitors', 'Page views', 'Returning', 'Pages per visitor']) assert.ok(html.includes(`<small>${label}</small>`), label);
  assert.ok(html.includes('<b>25%</b>'), 'returning is a share of visitors');
});

test('trafficHtml escapes server strings', () => {
  const html = trafficHtml(DATA);
  assert.ok(html.includes('a&lt;b'));
  assert.ok(!html.includes('a<b'));
});

test('cohort cells are shaded by level', () => {
  const html = trafficHtml(DATA);
  assert.ok(html.includes(`<td class="tfx__c--${cellLevel(50)}">50%</td>`));
  assert.match(html, /<table class="tfx__grid">/);
});

test('an empty period renders without NaN', () => {
  const empty = { tiles: { ...zero, prev: zero }, perDay: [{ day: '2026-12-14', visitors: 0, views: 0 }], pages: [], refs: [], cohorts: [{ week: '2026-12-14', size: 0, back: [] }] };
  const html = trafficHtml(empty);
  assert.ok(html.includes('No visits in this period.'));
  assert.ok(!html.includes('NaN'));
});

test('cellLevel bands retention percentages', () => {
  assert.deepEqual([0, 10, 25, 50, 51].map(cellLevel), [0, 1, 2, 3, 4]);
});

test('the chart counts visitors when given a key, axis and nice', () => {
  assert.deepEqual([0, 1, 3, 7, 12, 60].map(niceCount), [1, 1, 5, 10, 20, 100]);
  const svg = barChart(DATA.perDay, { title: 'Visitors per day', key: 'visitors', axis: String, nice: niceCount, describe: p => `${p.label}: ${p.visitors} visitors` });
  assert.ok(svg.includes('aria-label="14 Dec: 3 visitors"'));
  assert.ok(!svg.includes('$'));
  const weeks = bucketed(Array.from({ length: 70 }, (_, i) => ({ day: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), visitors: 1, views: 2 })), ['visitors', 'views']);
  assert.equal(weeks[1].visitors, 7);
  assert.equal(weeks[1].views, 14);
});

test('a truncated report says its numbers are partial', () => {
  assert.ok(trafficHtml({ ...DATA, truncated: true }).includes('Too many visits to count them all'));
  assert.ok(!trafficHtml(DATA).includes('Too many visits'));
});
