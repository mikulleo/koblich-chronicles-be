import type { CollectionAfterChangeHook, CollectionConfig } from 'payload'

import { isAdmin } from '../access/adminOnly'
import { escapeHtml, sendMemberEmail, textToHtml } from '../membership/emails'
import { ONE_ON_ONE_DEFAULTS } from '../membership/schedule'

/**
 * 1-on-1 session requests.
 *
 * A member asks (via /api/membership/sessions); nothing is promised. Leoš either
 * declines or approves with a price — only then can the member pay (price 0 =
 * no charge, the request is simply confirmed). Scheduling details are filled in here.
 */

const formatPrice = (price: unknown, currency: unknown): string => {
  const amount = Number(price)
  if (!Number.isFinite(amount) || amount <= 0) return 'no charge'
  return `${amount.toFixed(amount % 1 === 0 ? 0 : 2)} ${String(currency ?? 'USD')}`
}

const emailMemberOnDecision: CollectionAfterChangeHook = ({ doc, previousDoc, req }) => {
  if (doc.status === previousDoc?.status) return doc
  // A price of 0 skips "approved" and goes straight from requested to confirmed
  const approved =
    doc.status === 'approved' || (doc.status === 'confirmed' && previousDoc?.status === 'requested')
  if (!approved && doc.status !== 'declined') return doc

  void (async () => {
    try {
      const userId = typeof doc.user === 'object' ? doc.user?.id : doc.user
      if (!userId) return
      const user = await req.payload.findByID({
        collection: 'users',
        id: userId,
        depth: 0,
        overrideAccess: true,
      })
      const note = doc.responseNote
        ? `<p style="margin-top: 16px;"><strong>Note from Leoš:</strong><br />${textToHtml(doc.responseNote)}</p>`
        : ''

      if (approved) {
        const free = !(Number(doc.price) > 0)
        await sendMemberEmail(req.payload, {
          to: user.email,
          subject: 'Your 1-on-1 request was approved — Koblich Chronicles',
          heading: 'Your 1-on-1 request was approved',
          bodyHtml: `
            <p>Good news — I can make time for a 1-on-1 with you.</p>
            <p><strong>Length:</strong> ${escapeHtml(doc.durationMinutes ?? ONE_ON_ONE_DEFAULTS.durationMinutes)} minutes<br />
            <strong>Price:</strong> ${escapeHtml(formatPrice(doc.price, doc.currency))}</p>
            ${note}
            <p>${
              free
                ? 'There is nothing to pay. I will be in touch by email to agree on a time.'
                : 'Once the session is paid for, I will be in touch by email to agree on a time.'
            }</p>
          `,
          cta: {
            label: free ? 'View your request' : 'Pay and confirm',
            path: '/membership/one-on-one',
          },
        })
      } else {
        await sendMemberEmail(req.payload, {
          to: user.email,
          subject: 'About your 1-on-1 request — Koblich Chronicles',
          heading: 'About your 1-on-1 request',
          bodyHtml: `
            <p>Thank you for asking. Unfortunately I can't fit a 1-on-1 in right now — between my own trading, managing money and family, the time simply isn't there for every request.</p>
            ${note}
            <p>The written Q&amp;A stays open to you, and you are welcome to ask again later.</p>
          `,
          cta: { label: 'Ask in the Q&A', path: '/membership/qa' },
        })
      }
    } catch (error) {
      req.payload.logger.error({ err: error }, `[membership] 1-on-1 email failed for request ${doc.id}`)
    }
  })()

  return doc
}

export const SessionRequests: CollectionConfig = {
  slug: 'session-requests',
  labels: { singular: '1-on-1 Request', plural: '1-on-1 Requests' },
  admin: {
    group: 'Membership',
    useAsTitle: 'excerpt',
    defaultColumns: ['excerpt', 'user', 'status', 'price', 'scheduledAt', 'createdAt'],
    description:
      'Members asking for a 1-on-1. Each request already carries the price announced on the site. Set status to Approved or Declined — the member is emailed either way. They can only pay after you approve.',
  },
  access: {
    // Members go through /api/membership/sessions (local API with overrideAccess)
    create: isAdmin,
    read: isAdmin,
    update: isAdmin,
    delete: isAdmin,
  },
  defaultSort: '-createdAt',
  hooks: {
    beforeChange: [
      ({ data, originalDoc }) => {
        const topic = String(data.topic ?? originalDoc?.topic ?? '')
        data.excerpt = topic.replace(/\s+/g, ' ').trim().slice(0, 90)

        const becomingApproved = data.status === 'approved' && originalDoc?.status !== 'approved'
        if (becomingApproved) {
          const price = data.price === undefined ? originalDoc?.price : data.price
          if (price === null || price === undefined || Number(price) < 0) {
            throw new Error('Set a price before approving (use 0 for no charge).')
          }
          // Nothing to pay → the request is confirmed straight away
          if (Number(price) === 0) data.status = 'confirmed'
        }
        return data
      },
    ],
    afterChange: [emailMemberOnDecision],
  },
  fields: [
    { name: 'excerpt', type: 'text', admin: { hidden: true } },
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
      admin: { position: 'sidebar', readOnly: true },
    },
    {
      name: 'topic',
      type: 'textarea',
      required: true,
      maxLength: 2000,
      admin: { description: 'What the member wants to talk about' },
    },
    {
      name: 'availability',
      type: 'text',
      maxLength: 300,
      admin: { description: 'Their time zone and when they are usually free' },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'requested',
      index: true,
      options: [
        { label: 'Requested', value: 'requested' },
        { label: 'Approved — waiting for payment', value: 'approved' },
        { label: 'Confirmed (paid / no charge)', value: 'confirmed' },
        { label: 'Completed', value: 'completed' },
        { label: 'Declined', value: 'declined' },
        { label: 'Cancelled by member', value: 'cancelled' },
      ],
      admin: { position: 'sidebar' },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'price',
          type: 'number',
          min: 0,
          admin: { description: 'Filled in with the announced price. Change it only if you agreed something else with this member; 0 = no charge.' },
        },
        {
          name: 'currency',
          type: 'select',
          defaultValue: 'USD',
          options: [
            { label: 'USD', value: 'USD' },
            { label: 'EUR', value: 'EUR' },
            { label: 'CZK', value: 'CZK' },
          ],
        },
        {
          name: 'durationMinutes',
          type: 'number',
          min: 10,
          defaultValue: ONE_ON_ONE_DEFAULTS.durationMinutes,
        },
      ],
    },
    {
      name: 'responseNote',
      type: 'textarea',
      maxLength: 2000,
      label: 'Note to the member',
      admin: { description: 'Optional — included in the approval / decline email and shown on their request.' },
    },
    {
      name: 'scheduledAt',
      type: 'date',
      admin: { date: { pickerAppearance: 'dayAndTime' }, description: 'Agreed date and time' },
    },
    {
      name: 'meetingLink',
      type: 'text',
      admin: { description: 'Zoom / Meet link — shown to the member once the session is confirmed' },
      validate: (value: string | null | undefined) =>
        !value || /^https:\/\//i.test(value) ? true : 'Use a full https:// link',
    },
    {
      name: 'paypalOrderId',
      type: 'text',
      index: true,
      admin: { position: 'sidebar', readOnly: true },
    },
    {
      name: 'paidAt',
      type: 'date',
      admin: { position: 'sidebar', readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
    {
      name: 'withdrawnAt',
      type: 'date',
      label: 'Member withdrew (refund due)',
      admin: {
        position: 'sidebar',
        readOnly: true,
        date: { pickerAppearance: 'dayAndTime' },
        description:
          'Set when the member cancels a paid session before it took place. Refund the payment in PayPal within 14 days of this date.',
      },
    },
    {
      name: 'refundedAt',
      type: 'date',
      label: 'Refund sent',
      admin: {
        position: 'sidebar',
        description: 'Fill in after you refunded the payment in PayPal — your own record.',
      },
    },
  ],
  timestamps: true,
}
