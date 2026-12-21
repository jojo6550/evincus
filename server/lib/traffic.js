import { jamaicaDay } from './orders.js';
import { periodBounds } from './stats.js';

// First-party page views, collected only after the visitor's consent (assets/js/consent.js). Two records per visitor:
//   visitor:<vid>            { first, seen }  the Jamaica day of the first visit; rewritten when `seen` is over 30 days old
//   visit:<day>:<vid>        { views, pages: { <page>: n }, ref, first }  one per visitor per Jamaica day
// No IP, user agent or order link is ever stored. Both expire 400 days after their last write.
const TTL = { expirationTtl: 34560000 };
const MAX_PAGES = 50, ATTEMPTS = 5, REFRESH_DAYS = 30, TOP = 10;
const DAY = 86400000;
const shift = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const monday = day => shift(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const byCount = (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1);

// The visitor's first day, creating its record on the first hit; null when `allowNew` refuses a new visitor.
async function firstDay(env, vid, day, allowNew) {
  const key = `visitor:${vid}`;
  const { value, version } = await env.ORDERS.getEntry(key);
  if (!value) {
    if (!(await allowNew())) return null;
    const put = { key, value: JSON.stringify({ first: day, seen: day }), opts: TTL };
    if (await env.ORDERS.commit({ checks: [{ key, version: null }], puts: [put] })) return day;
    return (await env.ORDERS.get(key, 'json'))?.first ?? day; // another tab created it first
  }
  const rec = JSON.parse(value);
  if (Date.parse(day) - Date.parse(rec.seen) > REFRESH_DAYS * DAY) {
    await env.ORDERS.commit({ checks: [{ key, version }], puts: [{ key, value: JSON.stringify({ first: rec.first, seen: day }), opts: TTL }] });
  }
  return rec.first;
}

// One page view. Only one browser writes a visit key, so a clash is rare: retry, then drop the view rather than fail.
// `allowNew` caps how fast one caller can mint visitors, so random ids can't flood the store.
export async function recordHit(env, { vid, page, ref }, now, { allowNew = async () => true } = {}) {
  const day = jamaicaDay(+now);
  const first = await firstDay(env, vid, day, allowNew);
  if (first === null) return;
  const key = `visit:${day}:${vid}`;
  for (let i = 0; i < ATTEMPTS; i++) {
    const cur = await env.ORDERS.getEntry(key);
    const v = cur.value ? JSON.parse(cur.value) : { views: 0, pages: {}, ref: ref ?? null, first };
    v.views++;
    if (Object.hasOwn(v.pages, page) || Object.keys(v.pages).length < MAX_PAGES) v.pages[page] = (v.pages[page] ?? 0) + 1;
    if (await env.ORDERS.commit({ checks: [{ key, version: cur.version }], puts: [{ key, value: JSON.stringify(v), opts: TTL }] })) return;
  }
}

function tally(rows) {
  const visitors = new Set(rows.map(r => r.vid)).size;
  const views = rows.reduce((s, r) => s + r.views, 0);
  const returning = new Set(rows.filter(r => r.first < r.day).map(r => r.vid)).size;
  return { visitors, views, returning, pagesPerVisitor: visitors ? Math.round(views / visitors * 10) / 10 : 0 };
}

// visits: [{ day, vid, views, pages, ref, first }]; bounds from periodBounds. A visitor is returning when any of
// their days in the range is after their first day.
export function computeTraffic(visits, { from, to, prevFrom, prevTo }) {
  const cur = visits.filter(r => r.day >= from && r.day <= to);
  const perDay = [];
  for (let d = from; d <= to; d = shift(d, 1)) {
    const rows = cur.filter(r => r.day === d);
    perDay.push({ day: d, visitors: new Set(rows.map(r => r.vid)).size, views: rows.reduce((s, r) => s + r.views, 0) });
  }
  const pages = new Map(), refs = new Map();
  for (const r of cur) {
    for (const [p, n] of Object.entries(r.pages)) pages.set(p, (pages.get(p) ?? 0) + n);
    const name = r.ref ?? 'Direct';
    (refs.get(name) ?? refs.set(name, new Set()).get(name)).add(r.vid);
  }
  return {
    tiles: { ...tally(cur), prev: tally(visits.filter(r => r.day >= prevFrom && r.day <= prevTo)) },
    perDay,
    pages: [...pages].sort(byCount).slice(0, TOP).map(([name, views]) => ({ name, views })),
    refs: [...refs].map(([name, s]) => [name, s.size]).sort(byCount).slice(0, TOP).map(([name, visitors]) => ({ name, visitors })),
  };
}

// The Monday of `today`'s week and the n - 1 before it, oldest first.
export function cohortWeeks(today, n = 8) {
  const last = monday(today);
  return Array.from({ length: n }, (_, i) => shift(last, -7 * (n - 1 - i)));
}

// For each week: the visitors first seen that week, and the % of them seen again in each later week of `weeks`.
export function computeCohorts(visits, weeks) {
  const cohort = new Map(weeks.map(w => [w, new Set()])), seen = new Map(weeks.map(w => [w, new Set()]));
  for (const r of visits) {
    cohort.get(monday(r.first))?.add(r.vid);
    seen.get(monday(r.day))?.add(r.vid);
  }
  return weeks.map((week, i) => {
    const vids = [...cohort.get(week)];
    const back = vids.length ? weeks.slice(i + 1).map(w => Math.round(100 * vids.filter(v => seen.get(w).has(v)).length / vids.length)) : [];
    return { week, size: vids.length, back };
  });
}

// Every visit row of `days`, one list per day, stopping at maxRows so a flood can't exhaust memory.
async function visitsOf(env, days, maxRows) {
  const rows = [];
  for (const day of days) {
    let cursor;
    do {
      const page = await env.ORDERS.list({ prefix: `visit:${day}:`, cursor, values: true });
      for (const { name, value } of page.keys) {
        if (rows.length >= maxRows) return { rows, truncated: true };
        rows.push({ day, vid: name.slice(name.lastIndexOf(':') + 1), ...JSON.parse(value) });
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
  }
  return { rows, truncated: false };
}

const daysBetween = (a, b) => { const out = []; for (let d = a; d <= b; d = shift(d, 1)) out.push(d); return out; };

// The Traffic tab's data: the period, the one before it, and the last 8 weeks' cohorts.
// shortcut: one list per day, fine to ~5k visitors/day; roll days up into a daily summary key if the tab gets slow.
export async function loadTraffic(env, { period, from, to, now, maxRows = 200000 }) {
  const bounds = periodBounds(period, now, { from, to });
  const weeks = cohortWeeks(jamaicaDay(+now));
  const days = new Set([...daysBetween(bounds.prevFrom, bounds.to), ...daysBetween(weeks[0], jamaicaDay(+now))]);
  const { rows, truncated } = await visitsOf(env, [...days].sort(), maxRows);
  return { period, from: bounds.from, to: bounds.to, truncated, ...computeTraffic(rows, bounds), cohorts: computeCohorts(rows, weeks) };
}
