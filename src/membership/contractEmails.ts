import type { Payload } from 'payload'

import type { User } from '@/payload-types'

import { escapeHtml, getSiteURL, sendMemberEmail } from './emails'
import {
  formatDateTime,
  formatLongDate,
  formatMoney,
  sellerHtml,
  SELLER,
  WITHDRAWAL_DAYS,
  withdrawalDeadline,
} from './legal'

/**
 * Emails that are part of the contract paperwork, not marketing:
 *  - the confirmation of the contract, sent right after subscribing
 *    (consumer law wants it on a "durable medium" — an email is one);
 *  - the acknowledgment that a withdrawal was received;
 *  - the reminder before a yearly plan renews.
 * They go to every member regardless of the "email me the weekly note" switch.
 */

type Plan = 'monthly' | 'yearly'

const planWords = (plan: Plan) =>
  plan === 'yearly'
    ? { label: 'Yearly membership', every: 'every year', per: 'per year' }
    : { label: 'Monthly membership', every: 'every month', per: 'per month' }

const row = (label: string, value: string): string => `
  <tr>
    <td style="padding: 6px 12px 6px 0; color: #64748b; vertical-align: top; white-space: nowrap;">${escapeHtml(label)}</td>
    <td style="padding: 6px 0; color: #1a1a2e; font-weight: 500;">${value}</td>
  </tr>`

const table = (rows: string[]): string =>
  `<table style="border-collapse: collapse; font-size: 14px; margin: 12px 0 20px;">${rows.join('')}</table>`

export const contractFooter = (): string =>
  `This email is the confirmation of your contract &mdash; please keep it. Seller: ${sellerHtml()}.`

const link = (href: string, label: string): string =>
  `<a href="${escapeHtml(href)}" style="color: #082d7d;">${label}</a>`

const h3 = (text: string): string => `<h3 style="font-size: 16px; margin: 28px 0 4px;">${text}</h3>`

/** The statutory model withdrawal form (Annex I(B) of Directive 2011/83/EU), filled in for this seller. */
const modelWithdrawalFormHtml = (subject: string): string => `
  <div style="border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px 16px; font-size: 13px; line-height: 1.7; color: #334155; margin: 12px 0;">
    <strong>Model withdrawal form</strong><br />
    <em>(complete and return this form only if you wish to withdraw from the contract)</em><br />
    To: ${escapeHtml(SELLER.name)}, ${escapeHtml(SELLER.address)}, ${escapeHtml(SELLER.email)}<br />
    I hereby give notice that I withdraw from my contract for the provision of the following service: ${escapeHtml(subject)}<br />
    Ordered on: ……………<br />
    Name of consumer: ……………<br />
    Address of consumer: ……………<br />
    Signature of consumer (only if this form is sent on paper): ……………<br />
    Date: ……………
  </div>`

/** What every order confirmation says about complaints and where to turn in a dispute. */
const complaintsAndDisputesHtml = (): string => `
  ${h3('If something is wrong')}
  <p>
    If the service does not work as described, or you have any other complaint, write to
    ${link(`mailto:${SELLER.email}`, SELLER.email)}. I confirm receipt and deal with it within a
    reasonable time; where a refund is due it is paid within 14 days, the way you paid (to your PayPal account or
    your card). Your statutory rights from defective performance are not limited in any way.
  </p>
  <p>
    If we cannot settle a dispute between us and you are a consumer, you can turn to the Czech Trade
    Inspection Authority (Česká obchodní inspekce), which handles out-of-court consumer disputes free
    of charge: ${link('https://coi.gov.cz/informace-o-adr/', 'coi.gov.cz/informace-o-adr')}. You can
    also complain to it as the supervisory authority.
  </p>`

export const sendContractConfirmation = (
  payload: Payload,
  user: User,
  args: {
    plan: Plan
    price: number
    /** Subscribed at the founding-member price, which stays for as long as this subscription runs */
    founding?: boolean
    currency: string
    subscriptionId: string
    startedAt: string
    nextBilling: string | null
    termsVersion?: string | null
  },
): Promise<boolean> => {
  const site = getSiteURL()
  const words = planWords(args.plan)
  const price = formatMoney(args.price, args.currency)
  const deadline = withdrawalDeadline(args.startedAt)

  return sendMemberEmail(payload, {
    to: user.email,
    subject: 'Your membership is active — confirmation of your order',
    heading: `Welcome${user.name ? `, ${user.name}` : ''} — and thank you`,
    bodyHtml: `
      <p>Your membership is active. Here is what you now have:</p>
      <ul style="padding-left: 20px; line-height: 1.9;">
        <li><strong>The weekly note</strong> &mdash; my view on the markets, in your inbox and on the site</li>
        <li><strong>Written Q&amp;A</strong> &mdash; ask me, and read what other members asked</li>
      </ul>

      <h3 style="font-size: 16px; margin: 28px 0 4px;">Your order</h3>
      ${table([
        row('What', `${words.label} &mdash; Koblich Chronicles`),
        row(
          'Price',
          `${price} ${words.per} (total price, nothing is added on top)${
            args.founding
              ? '. Founding-member price: it stays the same for as long as this subscription runs'
              : ''
          }`,
        ),
        row('Started', escapeHtml(formatDateTime(args.startedAt))),
        row(
          'Renewal',
          `Renews automatically ${words.every} and PayPal charges ${price} each time, until you cancel${
            args.nextBilling ? `. Next charge: ${escapeHtml(formatLongDate(args.nextBilling))}` : ''
          }.`,
        ),
        row('Payment', `PayPal subscription ${escapeHtml(args.subscriptionId)}`),
        row('Account', escapeHtml(user.email)),
      ])}

      <h3 style="font-size: 16px; margin: 28px 0 4px;">How to cancel</h3>
      <p>
        Any time, in one click: <a href="${site}/membership" style="color: #082d7d;">Membership page</a>
        &rarr; &ldquo;Cancel subscription&rdquo;. If you paid with a PayPal account, you can also cancel there under automatic payments.
        Cancelling stops all future charges; you keep access until the end of the period you already paid for.
      </p>

      ${h3(`Your right to withdraw (${WITHDRAWAL_DAYS} days)`)}
      <p>
        You have the right to withdraw from this contract within ${WITHDRAWAL_DAYS} days without
        giving any reason. The period ends ${WITHDRAWAL_DAYS} days after the day the contract was
        concluded${
          deadline ? `, that is at the end of ${escapeHtml(formatLongDate(new Date(deadline.getTime() - 24 * 60 * 60 * 1000)))}` : ''
        }. You asked for the membership to start straight away, and it did; that does not take the
        right away.
      </p>
      <p>
        To withdraw, tell me so by an unambiguous statement before the period ends. You can do it
        online: open the ${link(`${site}/membership`, 'Membership page')} while signed in and use
        <strong>&ldquo;Withdraw from contract here&rdquo;</strong>; I then confirm receipt by email
        straight away, with the content of your statement and the date and time it was sent. You can
        equally write to ${link(`mailto:${SELLER.email}`, SELLER.email)} or by post to the address
        below, and you may use this form, but you do not have to:
      </p>
      ${modelWithdrawalFormHtml(`${words.label} — Koblich Chronicles`)}
      <p>
        If you withdraw, I refund <strong>everything</strong> you paid for this subscription, without
        undue delay and no later than 14 days after I receive your withdrawal, the way you paid (to
        your PayPal account or your card), at no cost to you. (The law would let me keep a share for the days used; I do
        not.) Your access ends when you withdraw.
      </p>
      <p>
        The withdrawal right covers this new subscription. A later automatic renewal does not start
        a new withdrawal period &mdash; you can stop a renewal by cancelling before it.
      </p>

      ${h3('What you need to use it')}
      <p>
        A current web browser, an internet connection and this email address. There is no copy
        protection and nothing to install. I may improve or adjust how the members area works; if a
        change ever made the membership noticeably worse for you, you would be told in advance and
        could end the contract free of charge.
      </p>

      ${complaintsAndDisputesHtml()}

      ${h3('Good to know')}
      <p>
        The full terms you agreed to (version ${escapeHtml(args.termsVersion ?? '')}) are at
        ${link(`${site}/terms`, `${site.replace(/^https?:\/\//, '')}/terms`)}; the contract is in
        English, and this email together with those terms is your record of it. If the price ever
        changes, you are told by email before your next renewal and can cancel first. Everything in
        the membership is general education and my own opinion. It is not investment advice and
        never a recommendation to buy or sell anything, and I do not answer &ldquo;what should I buy
        or sell&rdquo; questions. I trade my own account and may hold positions in the markets I
        write about.
      </p>
    `,
    cta: { label: 'Open the members area', path: '/membership' },
    footer: contractFooter(),
  })
}

export const sendWithdrawalAcknowledgment = (
  payload: Payload,
  user: User,
  args: { receivedAt: string; plan: string | null | undefined; subscriptionId: string },
): Promise<boolean> =>
  sendMemberEmail(payload, {
    to: user.email,
    subject: 'Your withdrawal from the membership contract was received',
    heading: 'Withdrawal received',
    bodyHtml: `
      <p>This confirms that I received your withdrawal from the membership contract.</p>
      ${table([
        row('Received', escapeHtml(formatDateTime(args.receivedAt))),
        row('Contract', `Koblich Chronicles membership${args.plan ? ` (${escapeHtml(args.plan)})` : ''}`),
        row('PayPal subscription', escapeHtml(args.subscriptionId)),
        row('Name', escapeHtml(user.name || user.email)),
        row('Account', escapeHtml(user.email)),
        row('Your statement', 'I withdraw from my contract for the Koblich Chronicles membership.'),
        row('Sent via', 'the &ldquo;Withdraw from contract here&rdquo; function on the Membership page'),
      ])}
      <p>
        The subscription is cancelled and PayPal will not charge you again. Everything you paid for
        it will be refunded the way you paid (to your PayPal account or your card) within 14 days of the date above.
        Your access to the members area has ended.
      </p>
      <p>
        If this was a mistake, or the refund has not arrived by then, write to
        <a href="mailto:${SELLER.email}" style="color: #082d7d;">${SELLER.email}</a>.
      </p>
    `,
    footer: `Please keep this email as proof of your withdrawal. Seller: ${sellerHtml()}.`,
  })

export const sendRenewalReminder = (
  payload: Payload,
  user: User,
  args: { price: number; currency: string; renewsAt: string },
): Promise<boolean> => {
  const site = getSiteURL()
  const price = formatMoney(args.price, args.currency)
  return sendMemberEmail(payload, {
    to: user.email,
    subject: `Your yearly membership renews on ${formatLongDate(args.renewsAt)}`,
    heading: 'Your yearly membership renews soon',
    bodyHtml: `
      <p>
        A heads-up so it does not come as a surprise: your yearly Koblich Chronicles membership
        renews automatically on <strong>${escapeHtml(formatLongDate(args.renewsAt))}</strong>, and
        PayPal will charge <strong>${price}</strong> for another year.
      </p>
      <p>
        If you want to stay, there is nothing to do. If you would rather stop, cancel any time
        before that date on the <a href="${site}/membership" style="color: #082d7d;">Membership page</a>
        (&ldquo;Cancel subscription&rdquo;) &mdash; you keep access until
        the end of the year you already paid for.
      </p>
      <p>
        Questions? Write to ${link(`mailto:${SELLER.email}`, SELLER.email)}.
      </p>
    `,
    cta: { label: 'Manage my membership', path: '/membership' },
    footer: `You received this because you have a yearly membership at koblich-chronicles.com. Seller: ${sellerHtml()}.`,
  })
}

// ------------------------------------------------------------------ 1-on-1 session

export const sessionConfirmationHtml = (args: {
  amount: string
  minutes: number
  orderId: string
  paidAt: string
  email: string
}): string => {
  const site = getSiteURL()
  return `
    <p>Thank you &mdash; the payment went through. I will be in touch by email to agree on a date and time.</p>

    ${h3('Your order')}
    ${table([
      row('What', `One 1-on-1 online session of ${escapeHtml(args.minutes)} minutes with ${escapeHtml(SELLER.name)}`),
      row('Price', `${escapeHtml(args.amount)}, paid once (total price, nothing is added on top)`),
      row('Paid', escapeHtml(formatDateTime(args.paidAt))),
      row('Payment', `PayPal order ${escapeHtml(args.orderId)}`),
      row('Account', escapeHtml(args.email)),
    ])}

    ${h3('Calling it off, and your right to withdraw')}
    <p>
      You can call off the paid session and get a <strong>full refund</strong> at any time before it
      takes place &mdash; this goes further than the statutory 14-day right to withdraw, which you
      have as well. Online: ${link(`${site}/membership/one-on-one`, '1-on-1 page')} &rarr;
      <strong>&ldquo;Withdraw from contract here&rdquo;</strong>; or write to
      ${link(`mailto:${SELLER.email}`, SELLER.email)}. You may use this form, but you do not have to:
    </p>
    ${modelWithdrawalFormHtml('1-on-1 online session — Koblich Chronicles')}
    <p>
      The refund is paid within 14 days, the way you paid (to your PayPal account or your card). As you asked for the
      session to be held on the date we agree, even within the 14 days: once the session has taken
      place in full, the right to withdraw ends and the session cannot be refunded. If I cannot make
      the session happen, you get a full refund.
    </p>
    <p>
      The session is education and coaching about how to trade. It is not investment advice, and I
      will not tell you what to buy, sell or hold.
    </p>

    ${complaintsAndDisputesHtml()}

    <p>The full terms are at ${link(`${site}/terms`, `${site.replace(/^https?:\/\//, '')}/terms`)}.</p>
  `
}

export const sendSessionWithdrawalAcknowledgment = (
  payload: Payload,
  user: User,
  args: { receivedAt: string; amount: string; orderId: string },
): Promise<boolean> =>
  sendMemberEmail(payload, {
    to: user.email,
    subject: 'Your withdrawal from the 1-on-1 session was received',
    heading: 'Withdrawal received',
    bodyHtml: `
      <p>This confirms that I received your withdrawal from the contract for a 1-on-1 session.</p>
      ${table([
        row('Received', escapeHtml(formatDateTime(args.receivedAt))),
        row('Contract', '1-on-1 online session — Koblich Chronicles'),
        row('PayPal order', escapeHtml(args.orderId)),
        row('Name', escapeHtml(user.name || user.email)),
        row('Account', escapeHtml(user.email)),
        row('Your statement', 'I withdraw from my contract for the 1-on-1 session.'),
        row('Sent via', 'the &ldquo;Withdraw from contract here&rdquo; function on the 1-on-1 page'),
      ])}
      <p>
        The session is called off. The ${escapeHtml(args.amount)} you paid will be refunded the way
        you paid (to your PayPal account or your card) within 14 days of the date above. You are welcome to send a new
        request any time.
      </p>
      <p>
        If this was a mistake, or the refund has not arrived by then, write to
        ${link(`mailto:${SELLER.email}`, SELLER.email)}.
      </p>
    `,
    footer: `Please keep this email as proof of your withdrawal. Seller: ${sellerHtml()}.`,
  })
