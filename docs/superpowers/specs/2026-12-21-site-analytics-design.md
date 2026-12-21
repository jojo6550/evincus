# Site analytics: unique visitors and retention

Date: 2026-12-21. Status: approved by the owner on 2026-12-21.

## Intent

Staff want to see how many people visit the storefront, what they look at, where they come from and whether they come back. The numbers sit next to sales in the staff dashboard (`inventory.html`) and are collected first-party, without third-party scripts or sending visitor data off-site. Visitors are tracked only after they agree in a consent banner.

## Goals

- Unique visitors and page views per Jamaica day, for the same periods as the Stats tab (today, 7d, 30d, custom), with deltas against the previous period.
- New vs returning visitors.
- Top pages (home, eras, era sections, products) and top referrer sites.
- Weekly retention: visitors grouped by the week they first came, showing the share seen again in each later week.
- A consent banner on every public page. Tracking starts only after Accept, and the visitor can change the choice later.

## Non-goals

- Heatmaps, click maps, session replay or scroll tracking (ruled out by the owner).
- Linking a visitor to an order, account, email or newsletter signup. Conversion funnels are out of scope.
- Tracking the staff dashboard (`inventory.html`) or error pages.
- Real-time or live visitor counts.

## Anti-goals (a failure even if it works)

- Any write to browser storage, or any hit sent, before Accept.
- A third-party script, CSP loosening or an off-site call.
- Storing an IP address, user agent string, full referrer URL or query string.
- A banner that blocks the shop on phones, or one that cannot be dismissed with the keyboard.
- Any slowdown in page load or checkout: tracking is fire-and-forget and never awaited.

## Constraints

- No inline CSS or JS. Styles go in `assets/css/`, scripts in `assets/js/`, and markup comes from JS or static HTML.
- Mobile first: base CSS for about 375px and up, with `min-width` queries to scale up.
- Storage is the existing KV store (`env.ORDERS`, Deno KV through `server/lib/kv-store.js`). Values are capped at 64 KiB per chunk, and `commit({ checks })` gives version-checked writes.
- Days are Jamaica days (`jamaicaDay`). Period handling reuses `periodBounds` from `server/lib/stats.js`.
- Rate limiting uses `kvLimiter` wired in `main.js`, the same way as `BEACON_LIMIT`.
- The store uses hash routes on `index.html` (`#p-<slug>`, `#era-<slug>`, `#cart`) and `/products/<slug>` paths.

## Approaches considered

1. **First-party, in KV, with a consent banner (picked).** A random visitor ID goes in localStorage after Accept, page views go to a new `/api/hit`, and a Traffic tab is added to the dashboard. This is the only option that gives both unique visitors and retention while keeping data in-house. The cost is the banner, and visitors who decline are not counted.
2. **Plausible (hosted).** It is quickest, but it has no retention by design, costs about $9 a month, needs a CSP exception and sends data off-site.
3. **Cookieless, with a daily-salted IP hash.** It needs no banner, but it cannot recognise a return on a later day, so there is no retention.

The owner picked approach 1 with the consent banner.

## Design

### Consent (`assets/js/consent.js`)

- `localStorage['evincus_consent']` holds `{ v: 1, choice: 'yes' | 'no', at }`. Bumping `v` asks everyone again.
- When there is no stored choice, a bottom banner is injected. It is a non-modal `role="region"` with an `aria-label`, the text "We use first-party analytics to see which pages people visit. No ads, no third parties.", Accept and Decline buttons, and a link to `/policies#privacy`. It never covers the bag or checkout buttons: the page gets bottom padding the size of the banner while it shows.
- If `navigator.globalPrivacyControl === true`, the choice is treated as `no` and no banner is shown.
- Decline stores only the choice. Accept stores the choice, then starts tracking.
- An "Analytics settings" button in the footer of each public page, and in the privacy section of `policies.html`, clears the choice and shows the banner again. Choosing Decline after an earlier Accept deletes `evincus_vid`.
- Exports `hasConsent()` and `onConsent(fn)`.

### Tracker (`assets/js/analytics.js`)

- It runs only when `hasConsent()`. It also skips `navigator.webdriver`.
- `evincus_vid` is a `crypto.randomUUID()` created on the first consented page view.
- A page view is sent once on load and again on each `hashchange` that lands on a trackable route, using `navigator.sendBeacon` with a fetch-keepalive fallback, the same way as `beacon()` in `assets/js/api.js`.
- The payload is `{ vid, page, ref? }`:
  - `page` is normalised in the client to one of `/`, `/eras`, `/era/<slug>`, `/product/<slug>`, `/newsletter`, `/order` or `/policies`. Anything else is dropped. Query strings are never sent, so order tokens in `order.html` links are never sent.
  - `ref` is the referrer's hostname, and only when it is a different site.
- It is loaded from each public page's existing entry module (`index.js`, `eras.js`, `newsletter-page.js`, `order-page.js`), plus a new `policies.js` module script tag on `policies.html`. `consent.js` and `analytics.js` are added to the modulepreload lists.

### Collection (`POST /api/hit`, `server/routes/hit.js`)

- `HIT_LIMIT` is 60 per minute per IP, and the body is at most 1 KB (`readJson(req, 1024)`).
- Validation: `vid` is a UUID v4, `page` matches the allowlist regex and its slug matches `[a-z0-9-]{1,80}`, and `ref` is a hostname of at most 100 characters (`^[a-z0-9.-]+$`). Anything else returns 400 `invalid-hit`, and anything that looks like a bot user agent (`/bot|crawl|spider|preview/i`) returns 204 and is not stored. The user agent is read, never stored.
- It returns 204 even when stored. It is not blocked by `siteStatus`, so page views count during maintenance (an addition to the allowlist regex in `server/index.js`).
- Storage, in `server/lib/traffic.js`:
  - `visitor:<vid>` → `{ first: <day> }`, written once with a check that it does not exist. TTL 400 days, refreshed when it is older than 30 days.
  - `visit:<day>:<vid>` → `{ views, pages: { <page>: n }, ref, first }`. Only one browser writes each key, so the read-modify-write uses `commit` with a version check and up to 3 retries. A clash only drops a view count, never corrupts data. `pages` holds at most 50 entries. `ref` is the first external referrer of the day. TTL 400 days.
  - There are no IPs and no user agents, and nothing links to orders.

### Reporting (`GET /api/inventory/traffic`, visible to all staff like Stats)

- Takes `?period=&from=&to=` with the same rules as stats (`periodBounds`, up to 366 days).
- Lists `visit:<day>:` keys for each day in the current and previous period and aggregates:
  - tiles: `{ visitors, views, returning, pagesPerVisitor, prev: {…} }`. A visitor counts as returning when `first < day` for any of their days in the period.
  - `perDay: [{ day, visitors, views }]`
  - `pages`: top 10 by views, `refs`: top 10 by visitors (with "Direct" for none)
  - `cohorts`: the last 8 ISO weeks (Monday start, Jamaica days). Each row is `{ week, size, back: [pct week+1 … week+k] }`, and is always computed over the last 8 weeks whatever the period.
- `server/lib/traffic.js` exports pure `computeTraffic(visits, bounds)` and `computeCohorts(visits, weeks)` for tests.

### Dashboard (`assets/js/inventory-traffic.js`)

- A new tab `{ name: 'traffic', label: 'Traffic' }` after Stats in `TABS` (`assets/js/inventory.js`).
- It reuses the period chips, `tile()`/`delta()` from `inventory-stats.js` (exported if they are not already), and `barChart` from `inventory-chart.js`, which is generalised to take a value key and formatter instead of assuming cents.
- Sections:
  - 4 tiles: visitors, page views, returning %, pages per visitor
  - Visitors per day chart, with the Table toggle
  - Top pages and top referrers, using the `rank` list
  - Retention grid: one row per cohort week, with cells shaded by % (CSS classes, not inline styles). It scrolls sideways on phones.
- Server strings go through `esc()`.

### Privacy policy

The `#privacy` section of `policies.html` gets a paragraph covering:
- what is collected: a random ID in your browser, the pages viewed and the referring site
- why: to understand which pages people use
- how long it is kept: 13 months
- that nothing is collected without consent, and how to change the choice, with the "Analytics settings" button

### Tests (`tests/traffic.test.mjs`)

- The route rejects a bad `vid`, page or `ref`, an oversize body and the rate limit, and does not store bot user agents.
- A first hit writes `visitor:` and `visit:`, and a second hit the same day increments `views` and `pages`.
- `computeTraffic`: uniques, returning, prev-period tiles and top lists.
- `computeCohorts`: a hand-built 3-week fixture with known percentages.
- The client normaliser maps each route form to the right `page` and drops unknown ones. It is a pure function in `analytics.js`, imported by the test.

## Calls made without asking the owner

- The Traffic tab is visible to all staff, not only owners, like Stats.
- Data is kept 13 months (a 400-day TTL).
- A Global Privacy Control signal counts as Decline.
- A random ID is stored unhashed. It is not linked to anything, so hashing would add nothing.
- Cohorts are weekly, over the last 8 weeks.

## Left to the builder

- Banner visual styling within the site's existing look, plus the exact copy.
- The bot regex details and the counter retry count.
- Whether `barChart` is generalised or wrapped.
