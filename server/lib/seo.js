// Search and social metadata built from the catalog: robots.txt, sitemap.xml and the <head> of /products/<id>.
// Canonical URLs always name the production site, so staging copies never compete with it in search.
import { publicView, imagesFor, money } from '../../data/catalog.js';

// The bare domain is the live host: Render answers www with a 301 to it.
export const SITE = 'https://evincus.shop';
const HOST = new URL(SITE).hostname;

// Crawling is allowed only on the real domain, so onrender.com and local copies stay out of search. The Host header
// decides, not ENVIRONMENT, so a missing env var can't hide the live site.
export function crawlable(host) {
  const name = String(host ?? '').toLowerCase().replace(/:\d+$/, '');
  return name === HOST || name === `www.${HOST}`;
}
export const BRAND = 'Evincus Streetwear';

const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// JSON-LD is data, not script, but a "</script>" inside a value would still end the tag.
const ldJson = obj => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;
const list = words => words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

export const productImages = p => [...new Set([...(p.images ?? []), ...p.colors.flatMap(c => c.images ?? [])])];

export const robotsTxt = allowed => allowed
  ? `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /inventory\n\nSitemap: ${SITE}/sitemap.xml\n`
  : 'User-agent: *\nDisallow: /\n';

export function sitemapXml(data, now) {
  const { products } = publicView(data, now);
  const urls = [
    { loc: `${SITE}/`, priority: '1.0' },
    ...products.map(p => ({ loc: `${SITE}/products/${p.id}`, priority: '0.8', images: productImages(p), lastmod: p.updatedAt?.slice(0, 10) })),
    { loc: `${SITE}/eras`, priority: '0.6' },
    { loc: `${SITE}/policies`, priority: '0.3' },
  ];
  const entry = u => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${esc(u.lastmod)}</lastmod>` : ''}<priority>${u.priority}</priority>${(u.images ?? []).map(src => `<image:image><image:loc>${esc(`${SITE}/${src}`)}</image:loc></image:image>`).join('')}</url>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urls.map(entry).join('\n')}\n</urlset>\n`;
}

export function productDescription(p, era) {
  if (p.parts) return `${p.name} from the ${era.name} collection by ${BRAND}: ${list(p.parts.map(x => x.name))}, in your choice of colour and size each.`;
  const colors = p.colors.map(c => c.name);
  const sizes = p.sizes.length > 1 ? `Sizes ${p.sizes[0]} to ${p.sizes.at(-1)}` : `Size ${p.sizes[0]}`;
  return `${p.name} from the ${era.name} collection by ${BRAND}. ${p.fabric ? `${p.fabric}. ` : ''}In ${list(colors)}. ${sizes}.`;
}

const availability = (era, soldOut) => `https://schema.org/${era.status === 'archived' ? 'Discontinued' : soldOut ? 'OutOfStock' : 'InStock'}`;

// From policies.html#refund: requests within 24 hours of purchase, refunded to the original payment method.
const RETURN_POLICY = {
  '@type': 'MerchantReturnPolicy',
  applicableCountry: 'JM',
  returnPolicyCountry: 'JM',
  returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
  merchantReturnDays: 1,
  merchantReturnLink: `${SITE}/policies#refund`,
  refundType: 'https://schema.org/FullRefund',
};

// A media variant's pixel size, from the catalog's media map; null when the map lacks it.
function imageSize(media, src) {
  const entry = media?.[src];
  const width = entry?.variants?.find(v => v.src === src)?.width;
  return width && entry.width && entry.height ? { width, height: Math.round(entry.height * width / entry.width) } : null;
}

// Fills the product dialog's empty body, so the page's HTML names the product before any script runs. The
// storefront script replaces it with the full view.
export const productBody = (p, era) =>
  `<div class="pdp__body" id="pdpBody"><h2 id="pdpName">${esc(p.name)}</h2><p>${esc(productDescription(p, era))}</p><p>${money(p.priceCents)} JMD</p></div>`;

// Replaces index.html's default <!-- seo --> block. `p` comes from publicView with sales applied; `media` is the
// catalog's media map, for the social image's size.
export function productHead(p, era, media) {
  const url = `${SITE}/products/${p.id}`;
  const images = productImages(p).map(src => `${SITE}/${src}`);
  const ogSize = imageSize(media, productImages(p)[0]);
  const title = `${p.name} | ${BRAND}`;
  const description = productDescription(p, era);
  const price = (p.priceCents / 100).toFixed(2);
  const offer = soldOut => ({
    '@type': 'Offer',
    url,
    priceCurrency: 'JMD',
    price,
    ...(p.sale?.endsAt && { priceValidUntil: p.sale.endsAt.slice(0, 10) }),
    availability: availability(era, soldOut),
    itemCondition: 'https://schema.org/NewCondition',
    hasMerchantReturnPolicy: RETURN_POLICY,
    seller: { '@type': 'Organization', name: BRAND, url: `${SITE}/` },
  });
  const soldOut = new Set(p.soldOutVariants ?? []);
  return [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:type" content="product">`,
    `<meta property="og:site_name" content="${BRAND}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:url" content="${url}">`,
    ...(images[0] ? [`<meta property="og:image" content="${esc(images[0])}">`, `<meta property="og:image:alt" content="${esc(p.name)}">`] : []),
    ...(ogSize ? [`<meta property="og:image:width" content="${ogSize.width}">`, `<meta property="og:image:height" content="${ogSize.height}">`] : []),
    `<meta property="product:brand" content="${BRAND}">`,
    `<meta property="product:price:amount" content="${price}">`,
    `<meta property="product:price:currency" content="JMD">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    // A set is one Product (its pieces' stock decides it); anything else a ProductGroup with one Product per colour
    // and size, so each variant carries its own availability.
    p.parts ? ldJson({
      '@context': 'https://schema.org',
      '@type': 'Product',
      '@id': `${url}#product`,
      name: p.name,
      description,
      sku: p.id,
      url,
      image: images,
      category: p.category,
      brand: { '@type': 'Brand', name: BRAND },
      offers: offer(p.soldOut),
    }) :
    ldJson({
      '@context': 'https://schema.org',
      '@type': 'ProductGroup',
      '@id': `${url}#product`,
      name: p.name,
      description,
      productGroupID: p.id,
      url,
      image: images,
      category: p.category,
      ...(p.fabric && { material: p.fabric }),
      brand: { '@type': 'Brand', name: BRAND },
      variesBy: ['https://schema.org/color', 'https://schema.org/size'],
      hasVariant: p.colors.flatMap(c => p.sizes.map(size => ({
        '@type': 'Product',
        name: `${p.name} - ${c.name} / ${size}`,
        sku: `${p.id}|${c.name}|${size}`,
        color: c.name,
        size,
        image: (imagesFor(p, c.name) ?? []).map(src => `${SITE}/${src}`),
        offers: offer(soldOut.has(`${c.name}|${size}`)),
      }))),
    }),
    ldJson({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Shop', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: `${era.name} collection`, item: `${SITE}/eras` },
        { '@type': 'ListItem', position: 3, name: p.name, item: url },
      ],
    }),
  ].join('\n');
}
