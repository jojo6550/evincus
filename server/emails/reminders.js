// One-off emails a shopper triggered: a sold-out size is back, and a checkout left unpaid.
import { esc, money } from './html.js';
import { C, DISPLAY, BODY, mono, button, chip, block, shell } from './brand.js';

const text = (html, color = C.bone, size = 15) => `<p style="margin:0;font-family:${BODY};font-size:${size}px;line-height:1.55;color:${color}">${html}</p>`;
const title = t => `<div style="padding-top:16px;font-family:${DISPLAY};font-size:26px;line-height:1.05;text-transform:uppercase;color:${C.bone}">${t}</div>`;

// `p` is the public product; `color` and `size` the variant asked for.
export function restockEmail(p, { color, size }, site) {
  const link = `${site}/products/${encodeURIComponent(p.id)}`;
  return {
    subject: `Back in stock: ${p.name} in ${size}`,
    html: shell({
      title: "it's back",
      kicker: 'Back in stock',
      preview: `${p.name}, ${color}, size ${size} is back. Sizes go fast.`,
      site,
      body: block(`${chip('Back in stock')}
        ${title(esc(p.name))}
        <div style="padding:8px 0 20px">${mono(`${esc(color)} / ${esc(size)} &middot; ${money(p.priceCents)} JMD`)}</div>
        ${text('The size you asked about is back. We can only hold it once it is in your cart and paid, so it may not last.', C.smoke)}
        <div style="padding-top:22px">${button(link, 'Shop it')}</div>`),
      footerNote: `You asked to hear when this size was back. This is the only email you'll get about it.`,
    }),
  };
}

// `r` is a revealed, unpaid order (revealOrder); `link` reopens its cart on any device.
export function cartEmail(r, link, site) {
  const first = r.customer?.firstName;
  const items = r.lines.map(l => `<tr><td style="padding:12px 0;border-bottom:1px solid ${C.char}">
      <div style="font-family:${DISPLAY};font-size:14px;line-height:1.2;text-transform:uppercase;color:${C.bone}">${esc(l.name)}</div>
      <div style="padding-top:4px">${mono(`${esc(l.color)} / ${esc(l.size)} &middot; ${l.qty} &times; ${money(l.unitCents)}`)}</div>
    </td></tr>`).join('');
  return {
    subject: 'Your Evincus cart is waiting',
    html: shell({
      title: 'still want it?',
      kicker: 'Your cart',
      preview: "You didn't finish checking out. Your cart is one tap away.",
      site,
      body: block(`${chip('Not paid yet')}
        ${title(first ? `${esc(first)}, you left these.` : 'You left these.')}
        <div style="padding:10px 0 4px">${text("Your checkout wasn't paid, so we couldn't hold these. They're still in the store while sizes last.", C.smoke)}</div>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;margin:12px 0 22px;border-top:1px solid ${C.char}">${items}</table>
        ${button(link, 'Back to your cart')}`),
      footerNote: "You're getting this because you started checkout at Evincus and didn't pay. We send at most one of these a week.",
    }),
  };
}
