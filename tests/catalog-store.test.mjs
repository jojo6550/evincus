import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ERAS } from '../data/eras/index.js';
import manifest from '../assets/js/image-manifest.js';
import { seedCatalog, loadCatalog, defaultSku, migrateToJmd, CURRENCY_KEY, REV_KEY, ERA_ORDER_KEY, eraKey, productKey } from '../server/lib/catalog-store.js';
import { validateProduct, validateEra } from '../server/lib/catalog-save.js';
import { loadStock, stockKey, stockDoc } from '../server/lib/stock.js';
import { makeEnv, fakeKV, fakeMedia } from './helpers/fake-env.mjs';
import { skip, fileKv } from './helpers/deno-kv.mjs';
import { kvStore } from '../server/lib/kv-store.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const fresh = (kv = fakeKV()) => makeEnv({ ORDERS: kv, MEDIA: fakeMedia() });
const countLists = kv => { const n = { lists: 0 }; const list = kv.list.bind(kv); kv.list = async a => { n.lists++; return list(a); }; return n; };

test('seedCatalog imports the era files once, with photos, published eras, active products and seeded stock', async () => {
  const env = fresh();
  assert.equal(await seedCatalog(env, { modules: ERAS, manifest, root, seedStock: 10 }), true);
  assert.equal(await seedCatalog(env, { modules: ERAS, manifest, root, seedStock: 10 }), false);
  const cat = await loadCatalog(env);
  const tee = cat.products.find(p => p.id === '99-tee');
  assert.equal(tee.status, 'active');
  assert.match(tee.colors[0].images[0], /^media\/[0-9a-f]{24}-\d+\.webp$/);
  assert.ok(cat.media[cat.products[0].colors[0].images?.[0] ?? cat.products[0].images[0]].variants.length >= 2);
  assert.equal((await loadStock(env)).get('flaming-eye-tee|Classic Black|M').onHand, 10);
  assert.deepEqual(cat.eras.map(e => e.slug), ERAS.map(m => m.era.slug));
  assert.ok(cat.eras.every(e => e.state === 'published' && /^media\//.test(e.hero)));
  assert.equal(tee.skus['Navy|2XL'], '99-TEE-NVY-2XL');
  assert.ok(cat.products.every(p => !('soldOut' in p) && p.costCents === 0 && p.lowStockAt === 3 && p.continueSelling === false));
});

test('seedCatalog does nothing when the catalog rev key already exists', async () => {
  const env = fresh();
  await env.ORDERS.put(REV_KEY, JSON.stringify({ rev: 'x', eraOrder: [] }));
  assert.equal(await seedCatalog(env, { modules: ERAS, manifest, root, seedStock: 10 }), false);
  assert.equal((await env.MEDIA.list()).length, 0);
});

test('loadCatalog reloads only when catalog:rev changes', async () => {
  const env = fresh();
  await seedCatalog(env, { modules: ERAS, manifest, root, seedStock: 1 });
  const n = countLists(env.ORDERS);
  const a = await loadCatalog(env);
  const b = await loadCatalog(env);
  assert.equal(n.lists, 2); // era: and product:, once
  assert.equal(b, a);
  const head = await env.ORDERS.get(REV_KEY, 'json');
  await env.ORDERS.put(REV_KEY, JSON.stringify({ ...head, rev: 'next' }));
  assert.equal((await loadCatalog(env)).rev, 'next');
  assert.equal(n.lists, 4);
});

test('loadStock and loadCatalog follow list cursors', async () => {
  const kv = fakeKV({ pageSize: 2 });
  const env = fresh(kv);
  for (let i = 0; i < 5; i++) await kv.put(stockKey(`extra-${i}`), stockDoc(new Map([['c|M', { onHand: i, committed: 1 }]])));
  await seedCatalog(env, { modules: ERAS, manifest, root, seedStock: 4 });
  const stock = await loadStock(env);
  for (let i = 0; i < 5; i++) assert.deepEqual(stock.get(`extra-${i}|c|M`), { onHand: i, committed: 1 });
  assert.equal((await loadCatalog(env)).products.length, ERAS.flatMap(m => m.products).length);
});

test('seedCatalog writes one stock document per product, holding every variant', async () => {
  const env = fresh(fakeKV());
  await seedCatalog(env, { modules: ERAS, manifest, root, seedStock: 3 });
  const tee = ERAS.flatMap(m => m.products).find(p => p.id === 'flaming-eye-tee');
  const doc = await env.ORDERS.get(stockKey('flaming-eye-tee'), 'json');
  assert.deepEqual(Object.keys(doc).sort(), tee.colors.flatMap(c => tee.sizes.map(s => `${c.name}|${s}`)).sort());
  assert.deepEqual(doc['Classic Black|M'], { onHand: 3, committed: 0 });
  assert.equal(env.ORDERS.store.get(stockKey('flaming-eye-tee')).opts.metadata, undefined);
});

test('seedCatalog seeds sold-out products and variants at 0 whatever seedStock is, and does not store the flags', async () => {
  const base = ERAS.find(m => m.era.slug === 'core');
  const [a, b] = base.products;
  const mod = { era: base.era, products: [
    { ...a, soldOut: true, soldOutVariants: [] },
    { ...b, soldOut: false, soldOutVariants: ['Classic Black|M'] },
  ] };
  const env = fresh();
  await seedCatalog(env, { modules: [mod], manifest, root, seedStock: 10 });
  const stock = await loadStock(env);
  assert.equal(stock.get(`${a.id}|Classic Black|S`).onHand, 0);
  assert.equal(stock.get(`${a.id}|Lucent White|XL`).onHand, 0);
  assert.equal(stock.get(`${b.id}|Classic Black|M`).onHand, 0);
  assert.equal(stock.get(`${b.id}|Classic Black|L`).onHand, 10);
  assert.equal(stock.get(`${b.id}|Lucent White|M`).onHand, 10);
  assert.ok((await loadCatalog(env)).products.every(p => !('soldOut' in p) && !('soldOutVariants' in p)));
});

test('the seeded catalog keeps the era files\' era and product order', async () => {
  const env = fresh();
  await seedCatalog(env, { modules: ERAS, manifest, root, seedStock: 1 });
  const cat = await loadCatalog(env);
  assert.deepEqual(cat.products.map(p => p.id), ERAS.flatMap(m => m.products.map(p => p.id)));
  assert.deepEqual(cat.products.filter(p => p.era === 'core').map(p => p.position), ERAS.find(m => m.era.slug === 'core').products.map((_, i) => i));
});

test('defaultSku follows the colour-code rule and avoids clashes', () => {
  assert.equal(defaultSku('99-tee', 'Classic Black', 'M', new Set()), '99-TEE-BLK-M');
  assert.equal(defaultSku('99-tee', 'Lucent White', '2XL', new Set()), '99-TEE-WHT-2XL');
  assert.equal(defaultSku('99-tee', 'Classic Black', 'M', new Set(['99-TEE-BLK-M'])), '99-TEE-BLK-M-2');
  assert.equal(defaultSku('99-tee', 'Classic Black', 'M', new Set(['99-TEE-BLK-M', '99-TEE-BLK-M-2'])), '99-TEE-BLK-M-3');
});

test('seedCatalog writes the era order to its own key, and every seeded era and product passes the save rules', async () => {
  const env = fresh();
  await seedCatalog(env, { modules: ERAS, manifest, root, seedStock: 0 });
  assert.deepEqual(await env.ORDERS.get(ERA_ORDER_KEY, 'json'), ERAS.map(m => m.era.slug));
  assert.deepEqual(Object.keys(await env.ORDERS.get(REV_KEY, 'json')), ['rev']);
  const cat = await loadCatalog(env);
  for (const m of ERAS) {
    assert.deepEqual(validateEra(await env.ORDERS.get(eraKey(m.era.slug), 'json')), [], m.era.slug);
    for (const { id } of m.products) {
      const doc = await env.ORDERS.get(productKey(id), 'json');
      assert.deepEqual(validateProduct(doc, { eras: cat.eras, products: cat.products, stock: {}, current: doc }), [], id);
    }
  }
});

test('loadCatalog orders eras by catalog:era-order, falling back to catalog:rev for data seeded before it', async () => {
  const env = fresh();
  await seedCatalog(env, { modules: ERAS, manifest, root, seedStock: 0 });
  const slugs = ERAS.map(m => m.era.slug);
  await env.ORDERS.delete(ERA_ORDER_KEY);
  await env.ORDERS.put(REV_KEY, JSON.stringify({ rev: 'legacy', eraOrder: [...slugs].reverse() }));
  assert.deepEqual((await loadCatalog(env)).eras.map(e => e.slug), [...slugs].reverse());
  await env.ORDERS.put(ERA_ORDER_KEY, JSON.stringify(slugs));
  await env.ORDERS.put(REV_KEY, JSON.stringify({ rev: 'next', eraOrder: [...slugs].reverse() }));
  assert.deepEqual((await loadCatalog(env)).eras.map(e => e.slug), slugs);
});

test('a product\'s stock total is split evenly over its variants, the first taking the remainder', async () => {
  const base = ERAS.find(m => m.era.slug === 'core');
  const tee = base.products[0]; // 2 colours × 5 sizes
  const env = fresh();
  await seedCatalog(env, { modules: [{ era: base.era, products: [{ ...tee, stock: 32 }] }], manifest, root, seedStock: 7 });
  const doc = await env.ORDERS.get(stockKey(tee.id), 'json');
  const counts = tee.colors.flatMap(c => tee.sizes.map(s => doc[`${c.name}|${s}`].onHand));
  assert.deepEqual(counts, [4, 4, 3, 3, 3, 3, 3, 3, 3, 3]);
  assert.ok(!('stock' in (await loadCatalog(env)).products[0]));
});

test('the era files seed 30 per product outside core', async () => {
  const env = fresh();
  await seedCatalog(env, { modules: ERAS, manifest, root, seedStock: 0 });
  const stock = await loadStock(env);
  const total = p => p.colors.flatMap(c => p.sizes.map(s => stock.get(`${p.id}|${c.name}|${s}`).onHand)).reduce((a, b) => a + b, 0);
  for (const p of ERAS.filter(m => m.era.slug !== 'core').flatMap(m => m.products)) assert.equal(total(p), 30, p.id);
});

test('migrateToJmd: once, era-file prices for listed products, converted otherwise; a seeded catalog is already JMD', async () => {
  const seeded = fresh();
  await seedCatalog(seeded, { modules: ERAS, manifest, root, seedStock: 1 });
  assert.equal(await seeded.ORDERS.get(CURRENCY_KEY), 'JMD');
  assert.equal(await migrateToJmd(seeded, { modules: ERAS, rate: 157 }), false);
  assert.equal(await migrateToJmd(fresh(), { modules: ERAS, rate: 157 }), false, 'unseeded: nothing to move');

  const env = fresh();
  const usd = (id, over) => env.ORDERS.put(productKey(id), JSON.stringify({ id, era: 'core', priceCents: 3499, costCents: 1000, ...over }));
  await usd('99-tee', { salePriceCents: 2999 });
  await usd('old-cap', { priceCents: 2550, salePriceCents: 2000, jmdPriceCents: 450000, jmdSalePriceCents: 350000 });
  await usd('new-bag', { priceCents: 2550, salePriceCents: 2000 });
  await env.ORDERS.put(REV_KEY, JSON.stringify({ rev: 'a', eraOrder: ['core'] }));
  assert.equal(await migrateToJmd(env, { modules: ERAS, rate: 157.3 }), true);
  const rec = async id => JSON.parse(await env.ORDERS.get(productKey(id)));
  assert.deepEqual(await rec('99-tee'), { id: '99-tee', era: 'core', priceCents: 600000, costCents: 157300, salePriceCents: 471700 });
  assert.deepEqual(await rec('old-cap'), { id: 'old-cap', era: 'core', priceCents: 450000, costCents: 157300, salePriceCents: 350000 });
  assert.deepEqual(await rec('new-bag'), { id: 'new-bag', era: 'core', priceCents: 401100, costCents: 157300, salePriceCents: 314600 });
  const head = await env.ORDERS.get(REV_KEY, 'json');
  assert.notEqual(head.rev, 'a');
  assert.deepEqual(head.eraOrder, ['core'], 'the REV_KEY era-order fallback survives');
  assert.equal(await migrateToJmd(env, { modules: ERAS, rate: 157.3 }), false, 'never twice');
  assert.equal((await rec('99-tee')).priceCents, 600000);
  const norate = fresh();
  await norate.ORDERS.put(REV_KEY, '{"rev":"x"}');
  await assert.rejects(migrateToJmd(norate, { modules: ERAS, rate: NaN }));
});

test('migrateToJmd fits real KV commits with many products, and a rerun after a crash converts nothing twice', { skip }, async t => {
  const env = { ORDERS: kvStore(await fileKv(t)) };
  for (let i = 0; i < 12; i++) await env.ORDERS.put(productKey(`p${i}`), JSON.stringify({ id: `p${i}`, priceCents: 1000, costCents: 0 }));
  await env.ORDERS.put(REV_KEY, JSON.stringify({ rev: 'a' }));
  // A crash after p0 was converted: its done key is there, the marker isn't.
  await env.ORDERS.put(productKey('p0'), JSON.stringify({ id: 'p0', priceCents: 157000, costCents: 0 }));
  await env.ORDERS.put('catalog:jmd-done:p0', '');
  assert.equal(await migrateToJmd(env, { modules: [], rate: 157 }), true);
  const prices = await Promise.all(Array.from({ length: 12 }, async (_, i) => JSON.parse(await env.ORDERS.get(productKey(`p${i}`))).priceCents));
  assert.deepEqual(new Set(prices), new Set([157000]));
  assert.equal(await env.ORDERS.get(CURRENCY_KEY), 'JMD');
});
