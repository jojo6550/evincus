# Site Analytics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** First-party unique visitor, page view, referrer and weekly retention analytics, collected after consent and shown in a Traffic tab of the staff dashboard.

**Architecture:** A consent banner and tracker in the browser send page views to `POST /api/hit`. One KV record per visitor per Jamaica day (`visit:<day>:<vid>`) plus a first-seen record (`visitor:<vid>`) are written. `GET /api/inventory/traffic` aggregates the period's records with pure functions in `server/lib/traffic.js`, and `assets/js/inventory-traffic.js` renders them.

**Tech Stack:** Node 22, ES modules, the Deno KV store wrapper (`server/lib/kv-store.js`), `node:test`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-21-site-analytics-design.md`

## Global Constraints

- No inline CSS or JS: no `style=` attributes, no inline `<script>`/`<style>` blocks. CSS goes in `assets/css/`, JS in `assets/js/`.
- Mobile first: base CSS for about 375px, `min-width` media queries only.
- No IP, user agent string, full referrer URL or query string is ever stored.
- No browser storage write and no hit before Accept. `navigator.globalPrivacyControl === true` counts as Decline.
- Days are Jamaica days: `jamaicaDay(ms)` from `server/lib/orders.js`.
- KV TTL for `visit:` and `visitor:` keys: `expirationTtl: 34560000` (400 days).
- Every server string rendered in the dashboard goes through `esc()`.
- **No commits.** `server/index.js`, `main.js` and `server/lib/http.js` already carry the owner's uncommitted changes. Leave all commits to the owner, and list the changed files at the end.

## Review Focus

- **localStorage throws** (Safari private mode, or storage disabled): the page must work normally, show no banner error and send no hits. Test in Task 4 (`readChoice` with a throwing storage).
- **Hash routes the tracker does not know** (`#cart`, `#era-` with a bad slug, `/products/UPPER`): no hit is sent and nothing throws. Test in Task 4 (`pagePath` table).
- **Two tabs open at once** send hits for the same `visit:<day>:<vid>` key: the version check retries, and no record is lost or duplicated. Test in Task 1 (concurrent `recordHit`).
- **A period with no visits** (a new site, or a custom range before launch): the tiles show 0 with no division by zero (`pagesPerVisitor` is 0), and the cohort rows have `size: 0` with an empty `back`. Tests in Task 1 and Task 5.
- **A referrer hostname with markup characters** cannot get through validation, and the dashboard still escapes it. Tests in Task 2 (the route rejects `<`) and Task 5 (`esc` in `trafficHtml`).

---

### Task 1: Traffic storage and aggregation (`server/lib/traffic.js`)

**Files:**
- Create: `server/lib/traffic.js`
- Test: `tests/traffic.test.mjs`

**Interfaces:**
- Consumes: `jamaicaDay` (`server/lib/orders.js`); `env.ORDERS.{getEntry, commit, list}` (`commit({ checks: [{ key, version }], puts: [{ key, value, opts }] }) → boolean`, where `version: null` means "must not exist").
- Produces:
  - `recordHit(env, { vid, page, ref }, now: Date) → Promise<void>`
  - `computeTraffic(visits, bounds) → { tiles: { visitors, views, returning, pagesPerVisitor, prev: {same 4} }, perDay: [{ day, visitors, views }], pages: [{ name, views }], refs: [{ name, visitors }] }`
  - `computeCohorts(visits, weeks: string[]) → [{ week, size, back: number[] }]`
  - `cohortWeeks(today: string, n = 8) → string[]`: Monday days, oldest first, with the last being the Monday of `today`'s week.
  - In each case, `visits` is `[{ day, vid, views, pages: {}, ref: string|null, first }]`, and `bounds` is the result of `periodBounds` (`{ from, to, prevFrom, prevTo }`).

- [ ] **Step 1: Write the failing tests** in `tests/traffic.test.mjs` using `makeEnv()` from `./helpers/fake-env.mjs`:
  - `first hit writes visitor and visit records`: `recordHit(env, { vid: V1, page: '/', ref: 'instagram.com' }, NOW)` leads to `JSON.parse(await env.ORDERS.get('visitor:'+V1))` having `first === jamaicaDay(+NOW)`, and the `visit:<day>:<V1>` record deep-equalling `{ views: 1, pages: { '/': 1 }, ref: 'instagram.com', first: <day> }`.
  - `second hit the same day counts views and keeps the first ref`: a second hit with `page: '/eras'` and `ref: 'google.com'` gives `{ views: 2, pages: { '/': 1, '/eras': 1 }, ref: 'instagram.com' }`.
  - `a visit on a later day keeps the original first day`: a hit at NOW plus 2 days gives `visit:` with `first` set to the first day.
  - `pages caps at 50 distinct entries`: after 55 distinct pages there are 50 keys and `views === 55`.
  - `concurrent hits on one key both count`: `await Promise.all([recordHit(...), recordHit(...)])` gives `views === 2`.
  - `computeTraffic`, using a fixture of 3 visitors over 2 days plus 1 in the previous period, with exact tiles. For example, `returning` counts V2 (whose `first` is before its day). `pagesPerVisitor` is `views / visitors` rounded to 1 decimal place. `refs` with `ref: null` are named `'Direct'`. Lists are sorted descending and capped at 10.
  - `computeTraffic with no visits is all zeros`: `pagesPerVisitor === 0` and `perDay` has one zero row per day in the bounds.
  - `computeCohorts`: with weeks `['2026-11-30','2026-12-07','2026-12-14']`, 4 visitors first seen in week 1, 2 of them seen in week 2 and 1 in week 3, the result is `[{ week: '2026-11-30', size: 4, back: [50, 25] }, …]`. The last week's `back` is `[]`, and a week with no new visitors gives `size: 0, back: []`.
  - `cohortWeeks('2026-12-21', 3)` deep-equals `['2026-12-07','2026-12-14','2026-12-21']`.

- [ ] **Step 2: Run the tests to check they fail.** Run `node --test tests/traffic.test.mjs`. Expected: FAIL because the module was not found.

- [ ] **Step 3: Implement `server/lib/traffic.js`**:
  - `recordHit`: read `visitor:<vid>`. If it is missing, commit `{ first: day, seen: day }` with `version: null`. If it is present and `seen` is more than 30 days old, rewrite it with the new `seen`. Then do the read-modify-write of `visit:<day>:<vid>` under `checks: [{ key, version }]`, with up to 5 attempts and silent give-up. Both puts use `opts: { expirationTtl: 34560000 }`.
  - Cohort math: a visitor's cohort is the Monday of its `first`. `size` is the number of distinct vids in that cohort, and `back[k-1]` is `Math.round(100 * seenInWeek(k) / size)` for each later week up to the last of `weeks`.

- [ ] **Step 4: Run the tests to check they pass.** Run `node --test tests/traffic.test.mjs`. Expected: all pass.

### Task 2: `POST /api/hit`

**Files:**
- Create: `server/routes/hit.js`
- Modify: `server/index.js` (import, plus `['POST', /^\/api\/hit$/, hitRoute]` in `ROUTES` after the beacon route, plus `hit` added to the `siteStatus` exemption regex `^\/api\/(health|hit|newsletter…`), `server/lib/http.js` (`ERROR_CODES['invalid-hit'] = "That page view was not in the expected format."`), `main.js` (`HIT_LIMIT: kvLimiter(kv, 'hit', { limit: 60, period: 60 })`), `tests/helpers/fake-env.mjs` (`HIT_LIMIT: fakeLimiter(60)`)
- Test: `tests/traffic.test.mjs` (append)

**Interfaces:**
- Consumes: `recordHit` (Task 1), `readJson`, `fail` (`server/lib/http.js`).
- Produces: `hitRoute(req, c) → 204 | 400 invalid-hit | 413 | 429`.

- [ ] **Step 1: Write the failing tests.** Use `call('POST', '/api/hit', { raw, env, ip, headers })` in the same style as `tests/beacon.test.mjs`:
  - A valid `{ vid: <uuid v4>, page: '/product/99-tee', ref: 'instagram.com' }` gives 204, and the `visit:` record exists.
  - A body sent as `text/plain` is accepted.
  - Each of these gives 400 `invalid-hit` and nothing stored:
    - `vid` that is not a v4 UUID
    - `page: '/admin'`
    - `page: '/product/UPPER'`
    - `ref: '<script>'`
    - `ref` over 100 characters
    - an extra field
    - `[]`
  - A body over 1 KB gives 413.
  - The 61st hit from one IP within a minute gives 429.
  - `User-Agent: Googlebot/2.1` gives 204 with no `visit:` key stored.
  - With `env.STATUS = 'maintenance'` and a non-onrender host, the route still gives 204.

- [ ] **Step 2: Run the tests to check they fail.** Run `node --test tests/traffic.test.mjs`. Expected: the new tests fail with 404 not-found.

- [ ] **Step 3: Implement `hitRoute`** with these values:
  - order: limit first (`c.env.HIT_LIMIT`), then `readJson(req, 1024)`
  - allowed keys: `vid`, `page`, `ref`
  - `vid` regex: `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`
  - page regex: `^\/(?:|eras|newsletter|order|policies|era\/[a-z0-9-]{1,80}|product\/[a-z0-9-]{1,80})$`
  - `ref`: optional, `^[a-z0-9.-]{1,100}$`
  - bot regex on the user agent: `/bot|crawl|spider|slurp|preview|headless/i`, which returns 204 before storing
  - `await recordHit(c.env, body, c.now)`, then 204

- [ ] **Step 4: Run the tests to check they pass.** Run `node --test tests/traffic.test.mjs tests/beacon.test.mjs tests/security.test.mjs`. Expected: all pass.

### Task 3: `GET /api/inventory/traffic`

**Files:**
- Modify: `server/lib/traffic.js` (add `loadTraffic`), `server/routes/inventory.js` (add `trafficRoute`), `server/index.js` (`['GET', /^\/api\/inventory\/traffic$/, trafficRoute]`)
- Test: `tests/traffic.test.mjs` (append)

**Interfaces:**
- Consumes: `periodBounds` (`server/lib/stats.js`), `computeTraffic`, `computeCohorts`, `cohortWeeks` (Task 1), `requireStaff` (`server/lib/accounts.js`), `signIn` (`tests/helpers/staff.mjs`).
- Produces: `loadTraffic(env, { period, from, to, now }) → { ...computeTraffic(...), cohorts }`. `trafficRoute` returns that JSON with `Cache-Control: no-store`.

- [ ] **Step 1: Write the failing tests:**
  - Seed hits with `recordHit` over 3 days. Then `GET /api/inventory/traffic?period=7d` returns 200 for both a viewer cookie and an owner cookie, with the expected `tiles.visitors`, and `cohorts.length === 8`.
  - With no cookie it returns 401.
  - `period=custom&from=2026-12-10&to=2026-12-01` returns 400 `invalid-query`.

- [ ] **Step 2: Run the tests to check they fail.** Run `node --test tests/traffic.test.mjs`. Expected: the new tests fail with 404.

- [ ] **Step 3: Implement `loadTraffic`.** It lists `visit:<day>:` with `values: true` for every day in `[prevFrom..to]` and in the `cohortWeeks` span (each day once, paging with `cursor`). It parses each value into a `{ day, vid, ...record }` row, then calls the pure functions. Its doc comment names the shortcut: `shortcut: one list per day, fine to ~5k visitors/day; roll days up into a daily summary key if the tab gets slow`. `trafficRoute` mirrors `statsRoute` (`server/routes/inventory.js:278`) without the catalog.

- [ ] **Step 4: Run the tests to check they pass.** Run `node --test tests/traffic.test.mjs tests/stats.test.mjs`. Expected: all pass.

### Task 4: Consent banner, tracker and policy

**Files:**
- Create:
  - `assets/js/consent.js`
  - `assets/js/analytics.js`
  - `assets/js/policies.js`
- Modify:
  - `assets/js/index.js`, `assets/js/eras.js`, `assets/js/newsletter-page.js`, `assets/js/order-page.js`: add `import { startAnalytics } from './analytics.js'; startAnalytics();`
  - `index.html`, `eras.html`, `newsletter.html`, `order.html`, `policies.html`:
    - add `consent.js` and `analytics.js` to the modulepreload lists
    - add a footer button `<button type="button" class="link-btn" data-analytics-settings>Analytics settings</button>`
  - `policies.html`:
    - add `<script type="module" src="assets/js/policies.js"></script>`
    - add the analytics paragraph in `#privacy`, with the same button
  - `assets/css/index.css`: the `.consent` banner and `.link-btn`, mobile first
- Test: `tests/analytics-client.test.mjs`

**Interfaces:**
- Produces:
  - `consent.js`:
    - `readChoice(storage) → 'yes' | 'no' | null`. It returns null when storage throws, the JSON is bad, or `v !== 1`.
    - `hasConsent() → boolean`
    - `initConsent(onAccept: () => void) → void`. It renders the banner when the choice is null and GPC is not set, and wires every `[data-analytics-settings]` button.
  - `analytics.js`:
    - `pagePath(pathname: string, hash: string) → string | null`
    - `startAnalytics() → void`
  - `policies.js`: calls `startAnalytics()`.

- [ ] **Step 1: Write the failing tests** in `tests/analytics-client.test.mjs`. They import only the pure exports, since the modules must not touch `document` or `localStorage` at import time.
  - The `pagePath` table:

    | Input | Result |
    |---|---|
    | `('/', '')` | `'/'` |
    | `('/index.html', '#p-99-tee')` | `'/product/99-tee'` |
    | `('/', '#era-catastrophe')` | `'/era/catastrophe'` |
    | `('/', '#cart')` | `'/'` |
    | `('/products/99-tee', '')` | `'/product/99-tee'` |
    | `('/eras.html', '')` | `'/eras'` |
    | `('/order', '')` | `'/order'` |
    | `('/policies.html', '#privacy')` | `'/policies'` |
    | `('/products/UPPER', '')` | `null` |
    | `('/inventory.html', '')` | `null` |
    | `('/', '#era-' + 'x'.repeat(81))` | `null` |
  - `readChoice`:
    - `readChoice({ getItem: () => { throw new Error() } })` gives `null`
    - bad JSON gives `null`
    - `{"v":0,"choice":"yes"}` gives `null`
    - `{"v":1,"choice":"no"}` gives `'no'`

- [ ] **Step 2: Run the tests to check they fail.** Run `node --test tests/analytics-client.test.mjs`. Expected: FAIL because the module was not found.

- [ ] **Step 3: Implement.** Exact copy and values:
  - Banner text: "We use first-party analytics to see which pages people visit. No ads, no third parties." It has an "Accept" and a "Decline" button and a "Privacy policy" link to `/policies#privacy`. Markup is `<section class="consent" role="region" aria-label="Analytics consent">`.
  - While the banner shows, `document.body.classList.add('has-consent')`, and the CSS gives `body.has-consent` bottom padding equal to the banner height.
  - Storage keys:
    - `evincus_consent` = `JSON.stringify({ v: 1, choice, at: new Date().toISOString() })`
    - `evincus_vid` = `crypto.randomUUID()`, created only after Accept. Decline removes `evincus_vid`.
  - Sending: send `{ vid, page, ref? }` on start and on `hashchange` when `pagePath` returns a value different from the last one sent. `ref` is `new URL(document.referrer).hostname` only on the first send and only when it differs from `location.hostname`. Transport is `navigator.sendBeacon(API_BASE + '/api/hit', new Blob([json], { type: 'text/plain' }))` with the same fetch-keepalive fallback as `beacon()` in `assets/js/api.js`, reusing `API_BASE` from there.
  - Skip everything when `navigator.webdriver` is set.
  - Policy paragraph: "With your consent, we keep a random ID in your browser and record the pages you view on this site and the site that sent you here, to understand which pages people use. It is not linked to your orders, is not shared, and is deleted after 13 months. Nothing is collected if you decline or your browser sends a Global Privacy Control signal. You can change your choice at any time:" followed by the settings button.

- [ ] **Step 4: Run the tests to check they pass.** Run `node --test tests/analytics-client.test.mjs tests/preload.test.mjs tests/policies.test.mjs tests/static.test.mjs tests/security.test.mjs`. Expected: all pass. If `preload.test` checks the module graph, the new preloads satisfy it.

- [ ] **Step 5: Check in the browser.** Run `npm run dev` and open `/` at a width of 375px:
  - The banner shows and does not cover the bag button.
  - Decline: reload shows no banner and no `/api/hit` request in the network panel.
  - Accept: a `/api/hit` request returns 204, and opening a product sends a second request.
  - "Analytics settings" brings the banner back.

### Task 5: Traffic tab in the dashboard

**Files:**
- Create: `assets/js/inventory-traffic.js`
- Modify:
  - `assets/js/inventory-chart.js`:
    - `bucketed(data, keys = ['cents', 'orders'])` sums each of `keys`
    - `barChart(days, { title, key = 'cents', axis = v => dollars(v, v % 100 === 0), nice = niceMax, describe: say = describe })`
    - add `export const niceCount = v => …`: the smallest 1/2/5×10^k that is at least `max(v, 1)`
  - `assets/js/inventory-stats.js`: export `tile`
  - `assets/js/inventory.js`: add `{ name: 'traffic', label: 'Traffic' }` after `stats` in `TABS`
  - `inventory.html`: modulepreload for `inventory-traffic.js` if the stats module is preloaded there
  - `assets/css/inventory.css`: `.tfx__grid` and `.tfx__c--0` to `.tfx__c--4`
- Test: `tests/inventory-traffic.test.mjs`

**Interfaces:**
- Consumes: `GET /api/inventory/traffic` (Task 3), `delta`, `tile` (`inventory-stats.js`), `esc` (`inventory-products-view.js`), `barChart`, `bucketed`, `fmtDay` (`inventory-chart.js`).
- Produces: `trafficHtml(d, { table = false, vs }) → string`, and `cellLevel(pct) → 0 | 1 | 2 | 3 | 4` (0 when pct is 0, 1 up to 10, 2 up to 25, 3 up to 50, 4 above that).

- [ ] **Step 1: Write the failing tests:**
  - `trafficHtml(fixture)` contains these 4 tile labels: "Visitors", "Page views", "Returning", "Pages per visitor".
  - A ref named `'a<b'` renders as `a&#60;b`.
  - Each cohort cell has class `tfx__c--${cellLevel(pct)}`.
  - The empty-data fixture renders "No visits in this period." with no NaN anywhere in the output.
  - `cellLevel` returns `[0, 1, 2, 3, 4]` for `[0, 10, 25, 50, 51]`.
  - The existing `tests/stats.test.mjs` and `tests/inventory-client.test.mjs` pass unchanged, which proves the chart change keeps its defaults.

- [ ] **Step 2: Run the tests to check they fail.** Run `node --test tests/inventory-traffic.test.mjs`. Expected: FAIL because the module was not found.

- [ ] **Step 3: Implement.** `render(root)` copies the period-picker, load, sequence and error handling of `inventory-stats.js`, with the error "Couldn't load traffic. Check your connection and pick a period to try again." The chart call is `barChart(perDay, { title: 'Visitors per day', key: 'visitors', axis: String, nice: niceCount, describe: p => \`${p.label}: ${p.visitors} visitors, ${p.views} views\` })`, with `bucketed(perDay, ['visitors', 'views'])`. The retention grid is a `<table class="tfx__grid">` inside an `overflow-x: auto` wrapper, with header columns `Week of`, `Visitors`, `+1 wk` … `+7 wk`. Registering follows the `if (globalThis.document)` pattern at the end of `inventory-stats.js`.

- [ ] **Step 4: Run the full suite.** Run `npm test`. Expected: 0 failures.

- [ ] **Step 5: Check in the browser.** Sign in to `/inventory.html` at a width of 375px and open the Traffic tab:
  - The tiles and chart render.
  - The grid scrolls sideways.
  - Switching to 7d and back to 30d reloads the data.
- [ ] **Step 6: Hand off.** List every created and modified file for the owner to review and commit.
