// Traffic tab: consented storefront visits. Numbers come from GET /api/inventory/traffic; every server string goes through esc().
import { api } from './inventory-api.js';
import { esc } from './inventory-products-view.js';
import { barChart, bucketed, fmtDay, niceCount } from './inventory-chart.js';
import { delta, tile } from './inventory-stats.js';

const PERIODS = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['custom', 'Custom']];
const VS = { today: 'yesterday', '7d': 'prev 7 days', '30d': 'prev 30 days', custom: 'prev period' };
const EMPTY = '<p class="empty">No visits in this period.</p>';
const share = t => (t.visitors ? Math.round(t.returning / t.visitors * 100) : 0);
const say = p => `${p.label}: ${p.visitors} visitor${p.visitors === 1 ? '' : 's'}, ${p.views} view${p.views === 1 ? '' : 's'}`;
const chart = perDay => barChart(perDay, { title: 'Visitors per day', key: 'visitors', axis: String, nice: niceCount, describe: say, none: 'No visits.' });

// Retention cell shade: 0 for none, then up to 10, 25, 50 and above 50 percent.
export const cellLevel = pct => (pct === 0 ? 0 : pct <= 10 ? 1 : pct <= 25 ? 2 : pct <= 50 ? 3 : 4);

function rank(list, key) {
  if (!list.length) return EMPTY;
  return `<ol class="rank">${list.map(r => `<li><span>${esc(r.name)}</span><em>${r[key]}</em><progress max="${list[0][key]}" value="${r[key]}" aria-hidden="true"></progress></li>`).join('')}</ol>`;
}

function cohortTable(cohorts) {
  const cols = Math.max(cohorts.length - 1, 0);
  const head = Array.from({ length: cols }, (_, i) => `<th scope="col">+${i + 1} wk</th>`).join('');
  const rows = cohorts.map(c => {
    const cells = Array.from({ length: cols }, (_, i) => (i < c.back.length ? `<td class="tfx__c--${cellLevel(c.back[i])}">${c.back[i]}%</td>` : '<td></td>')).join('');
    return `<tr><th scope="row">${esc(fmtDay(c.week))}</th><td>${c.size}</td>${cells}</tr>`;
  }).join('');
  return `<div class="tfx__scroll"><table class="tfx__grid"><thead><tr><th scope="col">Week of</th><th scope="col">New</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function trafficHtml(d, { table = false, vs = 'prev period' } = {}) {
  const t = d.tiles, p = t.prev;
  const rows = bucketed(d.perDay).map(r => `<tr><td>${esc(r.label)}</td><td>${r.visitors}</td><td>${r.views}</td></tr>`).join('');
  return `${d.truncated ? '<p class="note">Too many visits to count them all: these numbers are partial.</p>' : ''}
<div class="tiles stx__tiles">
  ${tile('Visitors', t.visitors, delta(t.visitors, p.visitors), vs)}
  ${tile('Page views', t.views, delta(t.views, p.views), vs)}
  ${tile('Returning', `${share(t)}%`, delta(share(t), share(p), { absolute: true }), vs)}
  ${tile('Pages per visitor', t.pagesPerVisitor, delta(t.pagesPerVisitor, p.pagesPerVisitor), vs)}
</div>
<section class="card"><h3 class="card__title">Visitors per day</h3>
  <div class="stx__tip" aria-live="polite" role="status"></div>
  <div class="stx__chart"${table ? ' hidden' : ''}>${chart(d.perDay)}</div>
  <div class="stx__table"${table ? '' : ' hidden'}><table><thead><tr><th>Period</th><th>Visitors</th><th>Views</th></tr></thead><tbody>${rows}</tbody></table></div>
  <button type="button" class="stx__link" data-act="table" aria-pressed="${table}">Table</button>
</section>
<section class="card"><h3 class="card__title">Top pages <small>views</small></h3>${rank(d.pages, 'views')}</section>
<section class="card"><h3 class="card__title">Where visitors came from <small>visitors</small></h3>${rank(d.refs, 'visitors')}</section>
<section class="card tfx__cohorts"><h3 class="card__title">Coming back <small>share of each week's new visitors seen again</small></h3>${cohortTable(d.cohorts)}</section>`;
}

function render(el) {
  const st = { period: '30d', from: '', to: '', table: false, data: null, error: '', seq: 0 };
  el.innerHTML = '<div class="stx"><div class="chips stx__seg" role="group" aria-label="Period"></div><form class="stx__range" hidden><label>From <input type="date" name="from" required></label><label>To <input type="date" name="to" required></label><button class="btn btn--line" type="submit">Apply</button></form><p class="note stx__msg" role="status"></p><div class="stx__body"></div></div>';
  const root = el.firstElementChild;
  const seg = root.querySelector('.stx__seg'), form = root.querySelector('.stx__range'), msg = root.querySelector('.stx__msg'), body = root.querySelector('.stx__body');

  const drawSeg = () => {
    seg.innerHTML = PERIODS.map(([k, label]) => `<button type="button" class="chip" data-period="${k}" aria-pressed="${st.period === k}">${label}</button>`).join('');
    form.hidden = st.period !== 'custom';
  };
  const draw = () => {
    msg.textContent = st.error;
    if (st.data) body.innerHTML = trafficHtml(st.data, { table: st.table, vs: VS[st.period] });
  };
  async function load() {
    const mine = ++st.seq;
    st.error = st.data ? '' : 'Loading…';
    draw();
    const q = new URLSearchParams({ period: st.period, ...(st.period === 'custom' && { from: st.from, to: st.to }) });
    try {
      const data = await api('GET', `/api/inventory/traffic?${q}`);
      if (mine !== st.seq || !root.isConnected) return;
      st.data = data;
      st.error = '';
    } catch (err) {
      if (mine !== st.seq || !root.isConnected) return;
      st.error = err.code === 'invalid-query' ? 'Pick a range of 1 to 366 days, from before to.' : "Couldn't load traffic. Check your connection and pick a period to try again.";
    }
    draw();
  }

  seg.addEventListener('click', e => {
    const k = e.target.closest('[data-period]')?.dataset.period;
    if (!k) return;
    st.period = k;
    drawSeg();
    if (k !== 'custom') load();
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    st.from = form.elements.from.value;
    st.to = form.elements.to.value;
    load();
  });
  body.addEventListener('click', e => {
    if (e.target.closest('[data-act="table"]')) { st.table = !st.table; draw(); body.querySelector('[data-act="table"]')?.focus(); }
  });
  // Hover and keyboard focus both show the day; the tip is a status line so screen readers hear it too.
  const show = e => {
    const slot = e.target.closest?.('.slot');
    if (!slot || !st.data) return;
    body.querySelector('.slot.hot')?.classList.remove('hot');
    slot.classList.add('hot');
    body.querySelector('.stx__tip').textContent = say(bucketed(st.data.perDay)[+slot.dataset.i]);
  };
  const hide = slot => {
    slot.classList.remove('hot');
    body.querySelector('.stx__tip').textContent = '';
  };
  body.addEventListener('pointerover', show);
  body.addEventListener('focusin', show);
  body.addEventListener('focusout', e => { const slot = e.target.closest?.('.slot'); if (slot) hide(slot); });
  body.addEventListener('pointerout', e => { const slot = e.target.closest?.('.slot'); if (slot && document.activeElement !== slot) hide(slot); });

  drawSeg();
  return load();
}

// The shell reads the DOM as it loads, so Node tests import this module without it.
if (globalThis.document) {
  import('./inventory.js').then(shell => shell.registerTab('traffic', { render }));
}
