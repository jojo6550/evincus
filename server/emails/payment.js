// Emails to the shopper about a payment that failed or went quiet, or a refund on its way.
import { esc, money } from './html.js';
import { C, DISPLAY, BODY, mono, button, chip, block, shell } from './brand.js';

const INSTAGRAM = 'https://www.instagram.com/evincus.sw/';
const text = html => `<p style="margin:0;padding-top:12px;font-family:${BODY};font-size:15px;line-height:1.55;color:${C.smoke}">${html}</p>`;

const CHECK_FIRST = `If your bank shows a charge for this order, please don't pay again: <a href="${INSTAGRAM}" style="color:${C.bone}">message us</a> with your order reference and we'll check it with WiPay. If there is no charge, you can try again.`;

// No refund amount is stated: WiPay's notice doesn't document whether its total is the refund or the whole payment.
const COPY = {
  'payment.failed': {
    subject: id => `Your payment didn't go through: order ${id}`, chip: 'Not paid', title: "Your payment didn't go through.",
    text: ["Your card payment was declined, so this order isn't paid. Your items are only held for a short time.",
      'You can try again or use another card. If you have already paid on another try, ignore this email.'],
    cta: 'Back to your cart',
  },
  'payment.error': {
    subject: id => `We couldn't complete your payment: order ${id}`, chip: 'Payment not completed', title: "We couldn't complete your payment.",
    text: ['Your card payment was not completed, and this order is not marked as paid.', CHECK_FIRST],
    cta: 'Back to your cart',
  },
  // Ours, not WiPay's: the shopper went to WiPay and no result ever came (closed page, lost signal, expired session).
  'payment.unfinished': {
    subject: id => `Did your payment go through? Order ${id}`, chip: 'Payment not received', title: "We haven't received your payment.",
    text: ["You went to WiPay to pay for this order, but we never got a result, so it isn't marked as paid and the items are no longer held.", CHECK_FIRST],
    cta: 'Back to your cart',
  },
  'payment.refund_requested': {
    subject: id => `Your refund is being processed: order ${id}`, chip: 'Refund requested', title: 'Your refund is being processed.',
    text: ["A refund for this order has been requested with WiPay, our payment provider. We'll email you when WiPay has processed it."],
    cta: 'Message us',
  },
  'payment.refunded': {
    subject: id => `Your refund is on its way: order ${id}`, chip: 'Refunded', title: 'Your refund is on its way.',
    text: ['WiPay has processed a refund for this order to the card you paid with. Your bank decides how long it takes to show.',
      "WiPay's processing fee is non-refundable."],
    cta: 'Message us',
  },
};
export const emailsShopper = event => Object.hasOwn(COPY, event);

// `r` is a revealed order (revealOrder); `cart` reopens its cart on any device.
export function paymentEmail(event, r, { cart, site }) {
  const copy = COPY[event], first = r.customer?.firstName;
  return {
    subject: copy.subject(r.id),
    html: shell({
      title: 'about your payment',
      kicker: copy.chip,
      preview: copy.text[0],
      site,
      body: block(`${chip(copy.chip)}
        <div style="padding-top:16px;font-family:${DISPLAY};font-size:26px;line-height:1.05;text-transform:uppercase;color:${C.bone}">${copy.title}</div>
        ${text(`${first ? `Hi ${esc(first)}. ` : ''}${copy.text[0]}`)}${copy.text.slice(1).map(text).join('')}
        <div style="padding:20px 0">${mono(`Order ${esc(r.id)} &middot; order total ${money(r.totalCents)} JMD`)}</div>
        ${button(copy.cta === 'Message us' ? INSTAGRAM : cart, copy.cta)}`),
      footerNote: `You're getting this because you placed order ${esc(r.id)} at Evincus.`,
    }),
  };
}
