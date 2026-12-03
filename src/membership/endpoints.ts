import type { Endpoint, PayloadRequest, Where } from 'payload'

import type {
  MemberQuestion,
  MembershipConfig,
  SessionRequest,
  User,
  WeeklyNote,
} from '@/payload-types'

import { notifyAdmin } from '../utilities/adminNotifications'
import {
  contractFooter,
  sendContractConfirmation,
  sendSessionWithdrawalAcknowledgment,
  sendWithdrawalAcknowledgment,
  sessionConfirmationHtml,
} from './contractEmails'
import { getSiteURL, sendMemberEmail } from './emails'
import { CURRENT_TERMS_VERSION, formatLongDate, formatMoney } from './legal'
import {
  cancelSubscription,
  captureOrder,
  createOrder,
  getOrder,
  getSubscription,
  PayPalError,
} from './paypal'
import type { MemberPdf } from './pdf'
import { currentOffer, matchPlan, memberPrice } from './pricing'
import { richTextToHTML } from './richText'
import { answerWithinDays, ONE_ON_ONE_DEFAULTS } from './schedule'
import { sendDueRenewalReminders } from './scheduler'
import {
  oneOnOneMode,
  parsePriceRange,
  parseSurveySource,
  parseVisitorKey,
  parseWouldUse,
  PRICE_RANGE_OPTIONS,
  summarizeAnswers,
} from './sessionSurvey'
import {
  isActiveMember,
  isAdminUser,
  summarizeMembership,
  syncMembership,
  withdrawalOpenUntil,
} from './state'

/**
 * /api/membership/* — the only way the website reads or writes membership data.
 *
 * The underlying collections (weekly-notes, member-questions, session-requests)
 * are admin-only on the generic REST API; these handlers apply the membership
 * rules and use the local API with overrideAccess.
 */

const json = (data: unknown, status = 200): Response => Response.json(data, { status })

const unauthorized = () => json({ error: 'Please sign in.', code: 'unauthorized' }, 401)
const membersOnly = () =>
  json({ error: 'This is for members only.', code: 'membership_required' }, 403)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readBody = async (req: PayloadRequest): Promise<Record<string, any>> => {
  try {
    const body = typeof req.json === 'function' ? await req.json() : {}
    return body && typeof body === 'object' ? body : {}
  } catch {
    return {}
  }
}

const cleanText = (value: unknown, maxLength: number): string =>
  String(value ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLength)

const getConfig = (req: PayloadRequest) =>
  req.payload.findGlobal({ slug: 'membership-config', depth: 0, overrideAccess: true })

/** The signed-in user with a freshly checked membership, or null. */
const currentUser = async (req: PayloadRequest): Promise<User | null> => {
  if (!req.user) return null
  return syncMembership(req.payload, req.user as unknown as User)
}

/** ISO codes from the "not sold in" setting, upper-cased. */
const parseCountries = (value: unknown): string[] =>
  String(value ?? '')
    .split(/[\s,;]+/)
    .map((code) => code.trim().toUpperCase())
    .filter((code) => /^[A-Z]{2}$/.test(code))

// EU member states other than the Czech Republic: subscription sales to consumers there
// count toward the EUR 10,000-a-year limit above which their VAT must be charged (OSS).
const EU_EXCEPT_CZ = new Set(
  'AT BE BG HR CY DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' '),
)

/** For the "new member" email: where this sale sits against the EU cross-border VAT limit. */
const euCrossBorderNote = async (
  req: PayloadRequest,
  config: MembershipConfig,
  country: string | null | undefined,
): Promise<{ label: string; value: string }[]> => {
  const members = await req.payload.find({
    collection: 'users',
    where: {
      and: [
        { 'membership.status': { in: ['active', 'cancelled'] } },
        { 'membership.provider': { equals: 'paypal' } },
      ],
    },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
    select: { country: true, membership: true },
  })
  let count = 0
  let yearly = 0
  for (const member of members.docs) {
    if (!EU_EXCEPT_CZ.has(String(member.country ?? '').toUpperCase())) continue
    count++
    const price = memberPrice(member.membership, config) ?? 0
    yearly += member.membership?.plan === 'yearly' ? price : price * 12
  }
  const code = String(country ?? '').toUpperCase()
  return [
    {
      label: 'Country (as chosen at sign-up)',
      value: `${code || 'not given'}${
        EU_EXCEPT_CZ.has(code) ? ' — other EU country: counts toward the EUR 10,000 VAT limit' : ''
      }`,
    },
    {
      label: 'EU members outside CZ',
      value: `${count} paying, about ${formatMoney(yearly, config.currency ?? 'USD')} a year at the prices they pay. Above EUR 10,000 of such sales in a calendar year you must register for the VAT One Stop Shop BEFORE the sale that crosses it. Exact figures: PayPal activity report by country.`,
    },
  ]
}

const routeId = (req: PayloadRequest): string => String(req.routeParams?.id ?? '')

const describeUser = (user: User): string => (user.name ? `${user.name} (${user.email})` : user.email)

// ------------------------------------------------------------------ serializers

const noteSummary = (note: WeeklyNote) => ({
  id: note.id,
  title: note.title,
  teaser: note.teaser,
  publishedAt: note.publishedAt ?? note.createdAt,
  status: note.status,
})

const questionForMember = (question: MemberQuestion, mine: boolean) => ({
  id: question.id,
  question: question.question,
  status: question.status,
  keepPrivate: mine ? Boolean(question.keepPrivate) : false,
  answerHtml: question.status === 'answered' ? richTextToHTML(question.answer) : '',
  answeredAt: question.answeredAt ?? null,
  createdAt: question.createdAt,
  mine,
})

const sessionForMember = (session: SessionRequest) => {
  const confirmed = session.status === 'confirmed' || session.status === 'completed'
  return {
    id: session.id,
    topic: session.topic,
    availability: session.availability ?? '',
    status: session.status,
    price: session.price ?? null,
    currency: session.currency ?? 'USD',
    durationMinutes: session.durationMinutes ?? null,
    responseNote: session.responseNote ?? '',
    scheduledAt: session.scheduledAt ?? null,
    meetingLink: confirmed ? (session.meetingLink ?? null) : null,
    paidAt: session.paidAt ?? null,
    withdrawnAt: session.withdrawnAt ?? null,
    // A paid session can be called off for a full refund until it has taken place
    canWithdraw: session.status === 'confirmed' && Boolean(session.paidAt),
    createdAt: session.createdAt,
  }
}

const findOwnSession = async (req: PayloadRequest, user: User): Promise<SessionRequest | null> => {
  const id = routeId(req)
  if (!id) return null
  const result = await req.payload.find({
    collection: 'session-requests',
    where: { and: [{ id: { equals: id } }, { user: { equals: user.id } }] },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return result.docs[0] ?? null
}

// -------------------------------------------------------------------------- PDF

const pdfResponse = ({ pdf, filename }: MemberPdf, inline = false): Response =>
  new Response(pdf, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
      'Content-Length': String(pdf.length),
      // Lets the website (another origin) read the file name
      'Access-Control-Expose-Headers': 'Content-Disposition',
      // Members-only content: never to be kept by a shared cache
      'Cache-Control': 'private, no-store',
    },
  })

const pdfFailed = (req: PayloadRequest, error: unknown, what: string): Response => {
  req.payload.logger.error({ err: error }, `[membership] PDF of ${what} failed`)
  return json(
    { error: 'The PDF could not be created right now. Please try again in a minute.', code: 'pdf_failed' },
    503,
  )
}

// --------------------------------------------------------------------- handlers

/** Public: is membership live, what does it cost, how much is in there. */
const configEndpoint: Endpoint = {
  path: '/membership/config',
  method: 'get',
  handler: async (req) => {
    const config = await getConfig(req)
    const offer = currentOffer(config)
    const [notes, answered] = await Promise.all([
      req.payload.count({
        collection: 'weekly-notes',
        where: { status: { equals: 'published' } },
        overrideAccess: true,
      }),
      req.payload.count({
        collection: 'member-questions',
        where: { status: { equals: 'answered' } },
        overrideAccess: true,
      }),
    ])

    return json({
      enabled: Boolean(config.enabled),
      currency: config.currency,
      // What someone who subscribes now pays — the founding price while it is offered
      monthlyPrice: offer.monthlyPrice,
      yearlyPrice: offer.yearlyPrice,
      paypal: {
        monthlyPlanId: offer.monthlyPlanId,
        yearlyPlanId: offer.yearlyPlanId,
      },
      founding: offer.founding
        ? {
            regularMonthlyPrice: offer.regular.monthlyPrice,
            regularYearlyPrice: offer.regular.yearlyPrice,
          }
        : null,
      notSoldIn: parseCountries(config.notSoldIn),
      maxOpenQuestions: config.maxOpenQuestions,
      // Questions are usually answered within a week, and at the latest within this many days
      qa: { answerWithinDays: answerWithinDays(config.qa?.answerWithinDays) },
      oneOnOne: {
        mode: oneOnOneMode(config.oneOnOne?.mode),
        // No price is announced while the survey is still finding out what a session is worth
        price:
          oneOnOneMode(config.oneOnOne?.mode) === 'requests'
            ? (config.oneOnOne?.defaultPrice ?? ONE_ON_ONE_DEFAULTS.price)
            : null,
        durationMinutes: config.oneOnOne?.durationMinutes ?? ONE_ON_ONE_DEFAULTS.durationMinutes,
        priceRanges: PRICE_RANGE_OPTIONS,
      },
      stats: { notes: notes.totalDocs, answeredQuestions: answered.totalDocs },
      termsVersion: CURRENT_TERMS_VERSION,
    })
  },
}

const meEndpoint: Endpoint = {
  path: '/membership/me',
  method: 'get',
  handler: async (req) => {
    const user = await currentUser(req)
    if (!user) return unauthorized()
    return json({ membership: summarizeMembership(user) })
  },
}

/** Called right after the PayPal popup approves a subscription. */
const activateEndpoint: Endpoint = {
  path: '/membership/paypal/activate',
  method: 'post',
  handler: async (req) => {
    if (!req.user) return unauthorized()
    const user = req.user as unknown as User
    const body = await readBody(req)
    const subscriptionId = cleanText(body.subscriptionId, 64)
    if (!/^I-[A-Z0-9]+$/i.test(subscriptionId)) {
      return json({ error: 'Missing subscription.' }, 400)
    }

    try {
      const [config, subscription] = await Promise.all([
        getConfig(req),
        getSubscription(subscriptionId),
      ])

      // The subscription must have been created for this account…
      if (subscription.custom_id !== `user-${user.id}`) {
        return json({ error: 'This subscription belongs to a different account.' }, 403)
      }
      // …on one of our plans…
      const matched = matchPlan(config, subscription.plan_id)
      if (!matched) return json({ error: 'Unknown subscription plan.' }, 400)
      const { plan } = matched

      // …and not already be attached to somebody else.
      const taken = await req.payload.find({
        collection: 'users',
        where: {
          and: [
            { 'membership.paypalSubscriptionId': { equals: subscriptionId } },
            { id: { not_equals: user.id } },
          ],
        },
        limit: 1,
        depth: 0,
        overrideAccess: true,
      })
      if (taken.totalDocs > 0) {
        return json({ error: 'This subscription is already in use.' }, 409)
      }

      if (subscription.status !== 'ACTIVE') {
        // Approved but the first payment has not gone through yet — the client retries.
        const pending = subscription.status === 'APPROVED' || subscription.status === 'APPROVAL_PENDING'
        return json(
          { pending, error: pending ? undefined : 'The subscription is not active.' },
          pending ? 202 : 400,
        )
      }

      const now = new Date().toISOString()
      const wasMember = isActiveMember(user)
      // A different subscription ID = a new contract: new consent, new withdrawal period.
      // (The page calls this again on reload; that must not restart the clock.)
      const isNewContract = user.membership?.paypalSubscriptionId !== subscriptionId
      const acceptedVersion = /^\d{4}-\d{2}-\d{2}$/.test(String(body.termsVersion ?? ''))
        ? String(body.termsVersion)
        : null
      const updated = (await req.payload.update({
        collection: 'users',
        id: user.id,
        data: {
          membership: {
            ...user.membership,
            status: 'active',
            plan,
            provider: 'paypal',
            paypalSubscriptionId: subscriptionId,
            // Stays with this subscription even after the settings change
            ...(isNewContract || !(Number(user.membership?.price) > 0)
              ? { price: matched.price, foundingMember: matched.founding }
              : {}),
            startedAt: user.membership?.startedAt || subscription.start_time || now,
            currentPeriodEnd: subscription.billing_info?.next_billing_time ?? null,
            lastSyncedAt: now,
            ...(isNewContract
              ? {
                  subscriptionStartedAt: now,
                  // The checkout cannot show the PayPal button before the box is ticked;
                  // what the browser reports is kept as the record of that consent.
                  termsAcceptedAt: acceptedVersion ? now : null,
                  termsVersion: acceptedVersion,
                  renewalReminderFor: null,
                }
              : {}),
          },
        },
        overrideAccess: true,
        depth: 0,
      })) as User

      if (isNewContract) {
        void sendContractConfirmation(req.payload, updated, {
          plan,
          price: matched.price,
          founding: matched.founding,
          currency: config.currency ?? 'USD',
          subscriptionId,
          startedAt: now,
          nextBilling: subscription.billing_info?.next_billing_time ?? null,
          termsVersion: acceptedVersion ?? CURRENT_TERMS_VERSION,
        })
      }

      if (!wasMember) {
        notifyAdmin({
          req,
          subject: `New member: ${describeUser(user)}`,
          heading: 'New paying member',
          intro: `${describeUser(user)} just subscribed.`,
          rows: [
            { label: 'Plan', value: plan },
            {
              label: 'Price',
              value: `${formatMoney(matched.price, config.currency ?? 'USD')}${matched.founding ? ' (founding member)' : ''}`,
            },
            { label: 'PayPal subscription', value: subscriptionId },
            { label: 'Next billing', value: subscription.billing_info?.next_billing_time },
            ...(await euCrossBorderNote(req, config, user.country).catch(() => [])),
          ],
          ctaPath: `/admin/collections/users/${user.id}`,
          ctaLabel: 'Open member',
        })
      }

      return json({ membership: summarizeMembership(updated) })
    } catch (error) {
      req.payload.logger.error({ err: error }, `[membership] activate failed for user ${user.id}`)
      const notFound = error instanceof PayPalError && error.status === 404
      return json(
        {
          error: notFound
            ? 'PayPal does not know this subscription.'
            : 'Could not confirm the subscription with PayPal. Please try again in a minute.',
        },
        notFound ? 404 : 502,
      )
    }
  },
}

const cancelEndpoint: Endpoint = {
  path: '/membership/cancel',
  method: 'post',
  handler: async (req) => {
    const user = await currentUser(req)
    if (!user) return unauthorized()

    const membership = user.membership
    if (membership?.provider !== 'paypal' || !membership.paypalSubscriptionId) {
      return json({ error: 'There is no subscription to cancel on this account.' }, 400)
    }
    if (membership.status === 'cancelled' || membership.status === 'expired') {
      return json({ membership: summarizeMembership(user) })
    }

    try {
      const subscription = await getSubscription(membership.paypalSubscriptionId)
      const paidThrough =
        subscription.billing_info?.next_billing_time ?? membership.currentPeriodEnd ?? null
      if (subscription.status === 'ACTIVE' || subscription.status === 'SUSPENDED') {
        await cancelSubscription(membership.paypalSubscriptionId, 'Cancelled by the member on the website')
      }

      const updated = (await req.payload.update({
        collection: 'users',
        id: user.id,
        data: {
          membership: {
            ...membership,
            status: 'cancelled',
            currentPeriodEnd: paidThrough,
            lastSyncedAt: new Date().toISOString(),
          },
        },
        overrideAccess: true,
        depth: 0,
      })) as User

      notifyAdmin({
        req,
        subject: `Membership cancelled: ${describeUser(user)}`,
        heading: 'A member cancelled',
        intro: `${describeUser(user)} cancelled their subscription.`,
        rows: [
          { label: 'Plan', value: membership.plan },
          { label: 'Access until', value: paidThrough },
        ],
        ctaPath: `/admin/collections/users/${user.id}`,
        ctaLabel: 'Open member',
      })

      return json({ membership: summarizeMembership(updated) })
    } catch (error) {
      req.payload.logger.error({ err: error }, `[membership] cancel failed for user ${user.id}`)
      return json(
        { error: 'Could not reach PayPal to cancel. Please try again in a minute. If it still fails, reply to your order confirmation email and I will cancel it for you.' },
        502,
      )
    }
  },
}

/**
 * "Withdraw from contract" — the statutory 14-day right for a new subscription.
 * Ends the subscription and the access at once, confirms it to the member by email,
 * and tells the admin to send the refund (refunds are sent by hand in PayPal).
 */
const withdrawEndpoint: Endpoint = {
  path: '/membership/withdraw',
  method: 'post',
  handler: async (req) => {
    const user = await currentUser(req)
    if (!user) return unauthorized()

    const membership = user.membership
    const openUntil = withdrawalOpenUntil(user)
    if (!membership?.paypalSubscriptionId || !openUntil) {
      return json(
        {
          error:
            'The 14-day withdrawal period for this subscription is over. You can still cancel it so it does not renew.',
          code: 'withdrawal_closed',
        },
        409,
      )
    }
    const subscriptionId = membership.paypalSubscriptionId

    try {
      const subscription = await getSubscription(subscriptionId)
      if (subscription.status === 'ACTIVE' || subscription.status === 'SUSPENDED') {
        await cancelSubscription(subscriptionId, 'Member withdrew from the contract within 14 days')
      }
    } catch (error) {
      // The withdrawal counts from the moment the member declares it, whatever PayPal
      // is doing — record it anyway and let the admin stop the subscription by hand.
      req.payload.logger.error(
        { err: error },
        `[membership] withdrawal of user ${user.id}: could not cancel ${subscriptionId} at PayPal`,
      )
      notifyAdmin({
        req,
        subject: `ACTION NEEDED: cancel PayPal subscription ${subscriptionId} by hand`,
        heading: 'Could not cancel a subscription at PayPal',
        intro: `${describeUser(user)} withdrew from the contract, but PayPal could not be reached to cancel the subscription. Cancel it in PayPal now so it does not charge again.`,
        rows: [{ label: 'PayPal subscription', value: subscriptionId }],
      })
    }

    const now = new Date().toISOString()
    const config = await getConfig(req)
    const updated = (await req.payload.update({
      collection: 'users',
      id: user.id,
      data: {
        membership: {
          ...membership,
          status: 'expired',
          currentPeriodEnd: now,
          withdrawnAt: now,
          refundedAt: null,
          lastSyncedAt: now,
        },
      },
      overrideAccess: true,
      depth: 0,
    })) as User

    const paid = memberPrice(membership, config)
    const refundBy = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
    notifyAdmin({
      req,
      subject: `REFUND DUE by ${formatLongDate(refundBy)}: ${describeUser(user)} withdrew`,
      heading: 'A member withdrew — refund due',
      intro: `${describeUser(user)} used the 14-day right to withdraw. The subscription is cancelled and their access has ended. You must refund everything they paid for this subscription by ${formatLongDate(refundBy)}: in PayPal open Activity, find the payment for this subscription, choose "Refund this payment" (full amount). Then fill in "Refund sent" on the member in the admin.`,
      rows: [
        { label: 'Plan', value: membership.plan },
        {
          label: 'Expected amount',
          value: paid !== null ? formatMoney(paid, config.currency ?? 'USD') : 'see PayPal',
        },
        { label: 'PayPal subscription', value: subscriptionId },
        { label: 'Subscribed', value: membership.subscriptionStartedAt },
        { label: 'Refund by', value: formatLongDate(refundBy) },
      ],
      ctaPath: `/admin/collections/users/${user.id}`,
      ctaLabel: 'Open member',
    })
    void sendWithdrawalAcknowledgment(req.payload, updated, {
      receivedAt: now,
      plan: membership.plan,
      subscriptionId,
    })

    return json({ membership: summarizeMembership(updated) })
  },
}

/** Admin: run the yearly-renewal reminder check now instead of waiting for the timer. */
const runRemindersEndpoint: Endpoint = {
  path: '/membership/admin/run-reminders',
  method: 'post',
  handler: async (req) => {
    if (!isAdminUser(req.user as unknown as User | null)) {
      return json({ error: 'Forbidden' }, 403)
    }
    return json({ sent: await sendDueRenewalReminders(req.payload) })
  },
}

const preferencesEndpoint: Endpoint = {
  path: '/membership/preferences',
  method: 'post',
  handler: async (req) => {
    if (!req.user) return unauthorized()
    const user = req.user as unknown as User
    const body = await readBody(req)
    if (typeof body.emailNotes !== 'boolean') return json({ error: 'Nothing to change.' }, 400)

    const updated = (await req.payload.update({
      collection: 'users',
      id: user.id,
      data: { membership: { ...user.membership, emailNotes: body.emailNotes } },
      overrideAccess: true,
      depth: 0,
    })) as User
    return json({ membership: summarizeMembership(updated) })
  },
}

// ------------------------------------------------------------------ weekly notes

/** Newest first. Drafts are only ever listed for the admin. */
const listNotes = async (req: PayloadRequest, includeDrafts: boolean) => {
  const result = await req.payload.find({
    collection: 'weekly-notes',
    where: includeDrafts ? {} : { status: { equals: 'published' } },
    sort: '-publishedAt',
    limit: 200,
    depth: 0,
    overrideAccess: true,
    select: { title: true, teaser: true, publishedAt: true, status: true, createdAt: true },
  })
  return result.docs.map((note) => noteSummary(note as WeeklyNote))
}

/** Public list: titles and teasers are the shop window. */
const notesListEndpoint: Endpoint = {
  path: '/membership/notes',
  method: 'get',
  handler: async (req) => {
    const user = await currentUser(req)
    return json({
      isMember: isActiveMember(user),
      notes: await listNotes(req, isAdminUser(user)),
    })
  },
}

const noteDetailEndpoint: Endpoint = {
  path: '/membership/notes/:id',
  method: 'get',
  handler: async (req) => {
    const user = await currentUser(req)
    const note = await req.payload
      .findByID({ collection: 'weekly-notes', id: routeId(req), depth: 1, overrideAccess: true })
      .catch(() => null)

    if (!note || (note.status !== 'published' && !isAdminUser(user))) {
      return json({ error: 'Note not found.' }, 404)
    }

    // The notes on either side, so a reader can page through the archive
    const all = await listNotes(req, isAdminUser(user))
    const position = all.findIndex((entry) => entry.id === note.id)
    const neighbour = (index: number) => {
      const entry = position === -1 ? undefined : all[index]
      return entry ? { id: entry.id, title: entry.title, publishedAt: entry.publishedAt } : null
    }

    const member = isActiveMember(user)
    return json({
      note: {
        ...noteSummary(note),
        locked: !member,
        html: member ? richTextToHTML(note.content) : null,
        newer: neighbour(position - 1),
        older: neighbour(position + 1),
      },
    })
  },
}

/**
 * The note as a PDF, for members — the same rule as reading it on the site. Built on
 * the first request and kept until the note changes; nothing is sent out by itself.
 */
const notePdfEndpoint: Endpoint = {
  path: '/membership/notes/:id/pdf',
  method: 'get',
  handler: async (req) => {
    const user = await currentUser(req)
    const note = await req.payload
      .findByID({ collection: 'weekly-notes', id: routeId(req), depth: 1, overrideAccess: true })
      .catch(() => null)

    // A draft exists only for the admin, who can check its PDF before publishing
    if (!note || (note.status !== 'published' && !isAdminUser(user))) {
      return json({ error: 'Note not found.' }, 404)
    }
    if (!user) return unauthorized()
    if (!isActiveMember(user)) return membersOnly()

    try {
      const { weeklyNotePdf } = await import('./pdf')
      return pdfResponse(await weeklyNotePdf(req.payload, note))
    } catch (error) {
      return pdfFailed(req, error, `weekly note ${note.id}`)
    }
  },
}

/**
 * Admin: the PDF of a note as it stands in the editor right now, saved or not —
 * the "Preview PDF" button on a weekly note in the admin.
 */
const previewNotePdfEndpoint: Endpoint = {
  path: '/membership/admin/notes/preview-pdf',
  method: 'post',
  handler: async (req) => {
    if (!isAdminUser(req.user as unknown as User | null)) {
      return json({ error: 'Forbidden' }, 403)
    }
    const body = await readBody(req)

    try {
      const { populateUploads, weeklyNotePdf } = await import('./pdf')
      const file = await weeklyNotePdf(req.payload, {
        id: /^\d+$/.test(String(body.id ?? '')) ? Number(body.id) : null,
        title: cleanText(body.title, 300),
        teaser: cleanText(body.teaser, 400),
        // The form holds only the IDs of the images — fill them in as a saved note has them
        content: await populateUploads(req.payload, body.content),
        publishedAt: typeof body.publishedAt === 'string' ? body.publishedAt : null,
      })
      return pdfResponse(file, true)
    } catch (error) {
      return pdfFailed(req, error, 'a weekly note preview')
    }
  },
}

// --------------------------------------------------------------------------- Q&A

/** Answered questions of other members that everybody may read */
const sharedAnswersWhere = (user: User): Where => ({
  and: [
    { status: { equals: 'answered' } },
    { keepPrivate: { not_equals: true } },
    { user: { not_equals: user.id } },
  ],
})

const questionsListEndpoint: Endpoint = {
  path: '/membership/questions',
  method: 'get',
  handler: async (req) => {
    const user = await currentUser(req)
    if (!user) return unauthorized()
    if (!isActiveMember(user)) return membersOnly()

    const [mine, shared, config] = await Promise.all([
      req.payload.find({
        collection: 'member-questions',
        where: { user: { equals: user.id } },
        sort: '-createdAt',
        limit: 200,
        depth: 1,
        overrideAccess: true,
      }),
      req.payload.find({
        collection: 'member-questions',
        where: sharedAnswersWhere(user),
        sort: '-answeredAt',
        limit: 200,
        depth: 1,
        overrideAccess: true,
      }),
      getConfig(req),
    ])

    return json({
      mine: mine.docs.map((question) => questionForMember(question, true)),
      // Other members' questions never carry who asked
      answered: shared.docs.map((question) => questionForMember(question, false)),
      openCount: mine.docs.filter((question) => question.status === 'open').length,
      maxOpen: config.maxOpenQuestions ?? 3,
    })
  },
}

/**
 * Every answer the member can read on the Q&A page — their own (private ones included)
 * and the ones shared by others, newest first — as one PDF.
 */
const questionsPdfEndpoint: Endpoint = {
  path: '/membership/questions/pdf',
  method: 'get',
  handler: async (req) => {
    const user = await currentUser(req)
    if (!user) return unauthorized()
    if (!isActiveMember(user)) return membersOnly()

    const find = (where: Where) =>
      req.payload.find({
        collection: 'member-questions',
        where,
        sort: '-answeredAt',
        limit: 200,
        depth: 1,
        overrideAccess: true,
      })
    const [mine, shared] = await Promise.all([
      find({ and: [{ user: { equals: user.id } }, { status: { equals: 'answered' } }] }),
      find(sharedAnswersWhere(user)),
    ])

    const answeredTime = (question: MemberQuestion): number =>
      new Date(question.answeredAt ?? question.createdAt).getTime()
    const entries = [
      ...mine.docs.map((question) => ({ question, mine: true })),
      // Other members' questions never carry who asked
      ...shared.docs.map((question) => ({ question, mine: false })),
    ].sort((a, b) => answeredTime(b.question) - answeredTime(a.question))
    if (entries.length === 0) {
      return json({ error: 'There are no answers to download yet.' }, 404)
    }

    try {
      const { qaPdf } = await import('./pdf')
      return pdfResponse(
        await qaPdf(
          req.payload,
          entries.map(({ question, mine: own }) => ({
            id: question.id,
            question: question.question,
            answer: question.answer,
            createdAt: question.createdAt,
            answeredAt: question.answeredAt,
            mine: own,
            keepPrivate: question.keepPrivate,
          })),
        ),
      )
    } catch (error) {
      return pdfFailed(req, error, `the Q&A for user ${user.id}`)
    }
  },
}

const askQuestionEndpoint: Endpoint = {
  path: '/membership/questions',
  method: 'post',
  handler: async (req) => {
    const user = await currentUser(req)
    if (!user) return unauthorized()
    if (!isActiveMember(user)) return membersOnly()

    const body = await readBody(req)
    const question = cleanText(body.question, 2000)
    if (question.length < 10) {
      return json({ error: 'Please write your question (at least a sentence).' }, 400)
    }

    const [config, open] = await Promise.all([
      getConfig(req),
      req.payload.count({
        collection: 'member-questions',
        where: { and: [{ user: { equals: user.id } }, { status: { equals: 'open' } }] },
        overrideAccess: true,
      }),
    ])
    const maxOpen = config.maxOpenQuestions ?? 3
    if (open.totalDocs >= maxOpen && !isAdminUser(user)) {
      return json(
        {
          error: `You already have ${open.totalDocs} questions waiting for an answer. Please wait for those first.`,
          code: 'too_many_open',
        },
        429,
      )
    }

    const created = await req.payload.create({
      collection: 'member-questions',
      data: {
        user: user.id,
        question,
        keepPrivate: body.keepPrivate === true,
        status: 'open',
      },
      overrideAccess: true,
      depth: 0,
    })

    notifyAdmin({
      req,
      subject: 'New member question',
      heading: 'A member asked a question',
      intro: `${describeUser(user)} asked a question in the members' Q&A.`,
      rows: [
        { label: 'Question', value: question },
        { label: 'Keep private', value: created.keepPrivate ? 'Yes' : 'No' },
        {
          label: 'Answer by',
          value: `${formatLongDate(
            new Date(Date.now() + answerWithinDays(config.qa?.answerWithinDays) * 24 * 60 * 60 * 1000),
          )} at the latest — that is what the Q&A page promises`,
        },
      ],
      ctaPath: `/admin/collections/member-questions/${created.id}`,
      ctaLabel: 'Answer it',
    })

    return json({ question: questionForMember(created, true) }, 201)
  },
}

// ------------------------------------------------------------------------ 1-on-1

// ------------------------------------------------------------ 1-on-1: the survey
//
// Open to anyone — signed in or not, member or not — and independent of the membership
// switch, so evidence can be gathered from every visitor. One answer per account; a
// visitor without one is recognised by a random ID their browser keeps.

const relationId = (value: unknown): unknown =>
  value && typeof value === 'object' ? (value as { id?: unknown }).id : value

const findInterest = async (req: PayloadRequest, where: Where) => {
  const result = await req.payload.find({
    collection: 'session-interest',
    where,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return result.docs[0] ?? null
}

/**
 * The answers this person gave: the one on their account, and the one this browser gave
 * (before signing in, or without an account). A browser ID never unlocks another
 * account's answer.
 */
const findOwnInterest = async (req: PayloadRequest, user: User | null, visitor: string | null) => {
  const byUser = user ? await findInterest(req, { user: { equals: user.id } }) : null
  const byVisitorRaw = visitor ? await findInterest(req, { visitor: { equals: visitor } }) : null
  const visitorOwner = relationId(byVisitorRaw?.user)
  const byVisitor =
    byVisitorRaw && (visitorOwner == null || (user && visitorOwner === user.id)) ? byVisitorRaw : null
  return { byUser, byVisitor, visitorTaken: Boolean(byVisitorRaw && !byVisitor) }
}

// Visitors without an account could answer again from a cleared browser; this caps
// new anonymous answers per network address (in memory — the backend runs one replica).
const ANONYMOUS_ANSWERS_PER_DAY = 10
const anonymousAnswers = new Map<string, number[]>()

const clientAddress = (req: PayloadRequest): string =>
  req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown'

const allowAnonymousAnswer = (req: PayloadRequest): boolean => {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000
  const address = clientAddress(req)
  const recent = (anonymousAnswers.get(address) ?? []).filter((time) => time > dayAgo)
  if (recent.length >= ANONYMOUS_ANSWERS_PER_DAY) {
    anonymousAnswers.set(address, recent)
    return false
  }
  recent.push(Date.now())
  anonymousAnswers.set(address, recent)
  // Keep the map small: drop addresses with nothing in the last day
  if (anonymousAnswers.size > 5000) {
    for (const [key, times] of anonymousAnswers) {
      if (!times.some((time) => time > dayAgo)) anonymousAnswers.delete(key)
    }
  }
  return true
}

/** This person's own answer (?visitor=<browser ID>); the admin also gets the tally of everybody's. */
const sessionInterestEndpoint: Endpoint = {
  path: '/membership/session-interest',
  method: 'get',
  handler: async (req) => {
    const user = await currentUser(req)
    const visitor = parseVisitorKey(req.searchParams.get('visitor'))

    const { byUser, byVisitor } = await findOwnInterest(req, user, visitor)
    const own = byUser ?? byVisitor
    const mine = own ? { wouldUse: own.wouldUse, priceRange: own.priceRange ?? null } : null
    if (!user || !isAdminUser(user)) return json({ mine })

    const all = await req.payload.find({
      collection: 'session-interest',
      limit: 0,
      pagination: false,
      depth: 0,
      overrideAccess: true,
    })
    return json({ mine, results: summarizeAnswers(all.docs) })
  },
}

/** Anyone may answer, signed in or not; answering again replaces the answer. */
const answerSessionInterestEndpoint: Endpoint = {
  path: '/membership/session-interest',
  method: 'post',
  handler: async (req) => {
    const user = await currentUser(req)
    const body = await readBody(req)
    const visitor = parseVisitorKey(body.visitor)
    if (!user && !visitor) return json({ error: 'Please reload the page and try again.' }, 400)

    const config = await getConfig(req)
    if (oneOnOneMode(config.oneOnOne?.mode) !== 'survey') {
      return json({ error: 'The survey is closed.' }, 403)
    }

    const wouldUse = parseWouldUse(body.wouldUse)
    if (!wouldUse) return json({ error: 'Please say whether you would use a 1-on-1.' }, 400)
    const priceRange = wouldUse === 'no' ? null : parsePriceRange(body.priceRange)
    if (wouldUse !== 'no' && !priceRange) {
      return json({ error: 'Please pick what a session would be worth to you.' }, 400)
    }

    const { byUser, byVisitor, visitorTaken } = await findOwnInterest(req, user, visitor)
    // This browser answered while signed in to an account: the answer belongs to that account
    if (!user && visitorTaken) {
      return json({ error: 'You already answered. Sign in to change your answer.' }, 409)
    }

    // Answered in this browser before signing in, and again on the account: keep one answer
    if (byUser && byVisitor && byVisitor.id !== byUser.id) {
      await req.payload.delete({
        collection: 'session-interest',
        id: byVisitor.id,
        overrideAccess: true,
      })
    }
    const own = byUser ?? byVisitor
    if (!own && !user && !allowAnonymousAnswer(req)) {
      return json({ error: 'Too many answers from your network today. Please try again tomorrow.' }, 429)
    }

    const data = {
      wouldUse,
      priceRange,
      // "Paying member" means a membership, not the admin's own access
      isMember: user ? isActiveMember({ membership: user.membership, roles: [] }) : false,
      source: parseSurveySource(body.source) ?? undefined,
      // An answer given before signing in moves onto the account
      ...(user ? { user: user.id } : {}),
      ...(visitor && !visitorTaken && !own?.visitor ? { visitor } : {}),
    }
    if (own) {
      await req.payload.update({
        collection: 'session-interest',
        id: own.id,
        data,
        overrideAccess: true,
        depth: 0,
      })
    } else {
      await req.payload.create({
        collection: 'session-interest',
        data,
        overrideAccess: true,
        depth: 0,
      })
    }
    return json({ mine: { wouldUse, priceRange } }, own ? 200 : 201)
  },
}

// ---------------------------------------------------------- 1-on-1: the requests

const PENDING_SESSION_STATUSES = ['requested', 'approved']

const sessionsListEndpoint: Endpoint = {
  path: '/membership/sessions',
  method: 'get',
  handler: async (req) => {
    const user = await currentUser(req)
    if (!user) return unauthorized()

    // A lapsed member still sees their own past requests
    const result = await req.payload.find({
      collection: 'session-requests',
      where: { user: { equals: user.id } },
      sort: '-createdAt',
      limit: 100,
      depth: 0,
      overrideAccess: true,
    })
    return json({
      isMember: isActiveMember(user),
      sessions: result.docs.map(sessionForMember),
    })
  },
}

const requestSessionEndpoint: Endpoint = {
  path: '/membership/sessions',
  method: 'post',
  handler: async (req) => {
    const user = await currentUser(req)
    if (!user) return unauthorized()
    if (!isActiveMember(user)) return membersOnly()

    const config = await getConfig(req)
    if (oneOnOneMode(config.oneOnOne?.mode) !== 'requests') {
      return json({ error: '1-on-1 requests are not open at the moment.' }, 403)
    }

    const body = await readBody(req)
    const topic = cleanText(body.topic, 2000)
    const availability = cleanText(body.availability, 300)
    if (topic.length < 20) {
      return json({ error: 'Please describe what you would like to cover (a few sentences).' }, 400)
    }

    const pending = await req.payload.count({
      collection: 'session-requests',
      where: {
        and: [{ user: { equals: user.id } }, { status: { in: PENDING_SESSION_STATUSES } }],
      },
      overrideAccess: true,
    })
    if (pending.totalDocs > 0) {
      return json({ error: 'You already have a request waiting.', code: 'already_pending' }, 409)
    }

    const created = await req.payload.create({
      collection: 'session-requests',
      data: {
        user: user.id,
        topic,
        availability,
        status: 'requested',
        // The announced price at the moment of asking; a later change does not touch this request
        price: config.oneOnOne?.defaultPrice ?? ONE_ON_ONE_DEFAULTS.price,
        currency: config.currency ?? 'USD',
        durationMinutes: config.oneOnOne?.durationMinutes ?? ONE_ON_ONE_DEFAULTS.durationMinutes,
      },
      overrideAccess: true,
      depth: 0,
    })

    notifyAdmin({
      req,
      subject: `1-on-1 request from ${describeUser(user)}`,
      heading: 'A member asked for a 1-on-1',
      intro: `${describeUser(user)} would like a 1-on-1. The request carries the announced price. Approve or decline — they are emailed either way.`,
      rows: [
        { label: 'Topic', value: topic },
        { label: 'Availability', value: availability },
      ],
      ctaPath: `/admin/collections/session-requests/${created.id}`,
      ctaLabel: 'Review request',
    })

    return json({ session: sessionForMember(created) }, 201)
  },
}

const cancelSessionEndpoint: Endpoint = {
  path: '/membership/sessions/:id/cancel',
  method: 'post',
  handler: async (req) => {
    if (!req.user) return unauthorized()
    const user = req.user as unknown as User
    const session = await findOwnSession(req, user)
    if (!session) return json({ error: 'Request not found.' }, 404)
    if (!PENDING_SESSION_STATUSES.includes(session.status)) {
      return json({ error: 'This request can no longer be withdrawn here.' }, 409)
    }

    const updated = await req.payload.update({
      collection: 'session-requests',
      id: session.id,
      data: { status: 'cancelled' },
      overrideAccess: true,
      depth: 0,
    })
    notifyAdmin({
      req,
      subject: `1-on-1 request withdrawn by ${describeUser(user)}`,
      heading: '1-on-1 request withdrawn',
      intro: `${describeUser(user)} withdrew their 1-on-1 request.`,
      rows: [{ label: 'Topic', value: session.topic }],
      ctaPath: `/admin/collections/session-requests/${session.id}`,
      ctaLabel: 'Open request',
    })
    return json({ session: sessionForMember(updated) })
  },
}

/** Approved request → create the PayPal order and hand back the approval link. */
const paySessionEndpoint: Endpoint = {
  path: '/membership/sessions/:id/pay',
  method: 'post',
  handler: async (req) => {
    if (!req.user) return unauthorized()
    const user = req.user as unknown as User
    const session = await findOwnSession(req, user)
    if (!session) return json({ error: 'Request not found.' }, 404)
    if (session.status !== 'approved' || !(Number(session.price) > 0)) {
      return json({ error: 'This request is not waiting for payment.' }, 409)
    }

    try {
      const base = `${getSiteURL()}/membership/one-on-one`
      const order = await createOrder({
        amount: Number(session.price),
        currency: session.currency ?? 'USD',
        description: `1-on-1 session with Leos Mikulka (${session.durationMinutes ?? ONE_ON_ONE_DEFAULTS.durationMinutes} min)`,
        customId: `session-${session.id}`,
        returnUrl: `${base}?session=${session.id}&paid=1`,
        cancelUrl: `${base}?session=${session.id}&cancelled=1`,
      })
      const approveUrl = order.links?.find((link) => link.rel === 'approve')?.href
      if (!approveUrl) throw new Error('PayPal returned no approval link')

      await req.payload.update({
        collection: 'session-requests',
        id: session.id,
        data: { paypalOrderId: order.id },
        overrideAccess: true,
        depth: 0,
      })
      return json({ approveUrl })
    } catch (error) {
      req.payload.logger.error({ err: error }, `[membership] creating order for session ${session.id} failed`)
      return json({ error: 'Could not start the payment. Please try again in a minute.' }, 502)
    }
  },
}

/** Back from PayPal → take the money and confirm the session. */
const captureSessionEndpoint: Endpoint = {
  path: '/membership/sessions/:id/capture',
  method: 'post',
  handler: async (req) => {
    if (!req.user) return unauthorized()
    const user = req.user as unknown as User
    const session = await findOwnSession(req, user)
    if (!session) return json({ error: 'Request not found.' }, 404)
    if (session.status === 'confirmed' || session.status === 'completed') {
      return json({ session: sessionForMember(session) })
    }
    if (session.status !== 'approved' || !session.paypalOrderId) {
      return json({ error: 'This request is not waiting for payment.' }, 409)
    }

    try {
      let order
      try {
        order = await captureOrder(session.paypalOrderId)
      } catch (error) {
        // Already captured (double click / page reload) → read the order instead
        if (error instanceof PayPalError && error.status === 422) {
          order = await getOrder(session.paypalOrderId)
        } else {
          throw error
        }
      }

      const unit = order.purchase_units?.[0]
      const capture = unit?.payments?.captures?.[0]
      const paid = capture?.amount ?? unit?.amount
      const amountOk =
        paid !== undefined &&
        paid.currency_code === (session.currency ?? 'USD') &&
        Math.abs(Number(paid.value) - Number(session.price)) < 0.005
      const forThisSession =
        (capture?.custom_id ?? unit?.custom_id) === `session-${session.id}`

      if (order.status !== 'COMPLETED' || !amountOk || !forThisSession) {
        req.payload.logger.error(
          `[membership] session ${session.id}: capture not accepted (status ${order.status}, amountOk ${amountOk}, forThisSession ${forThisSession})`,
        )
        return json({ error: 'The payment was not completed.' }, 402)
      }

      const updated = await req.payload.update({
        collection: 'session-requests',
        id: session.id,
        data: { status: 'confirmed', paidAt: new Date().toISOString() },
        overrideAccess: true,
        depth: 0,
      })

      notifyAdmin({
        req,
        subject: `1-on-1 paid by ${describeUser(user)}`,
        heading: 'A 1-on-1 session was paid',
        intro: `${describeUser(user)} paid for their 1-on-1. Time to agree on a date.`,
        rows: [
          { label: 'Amount', value: `${paid?.value} ${paid?.currency_code}` },
          { label: 'Topic', value: session.topic },
          { label: 'Availability', value: session.availability },
        ],
        ctaPath: `/admin/collections/session-requests/${session.id}`,
        ctaLabel: 'Open request',
      })
      void sendMemberEmail(req.payload, {
        to: user.email,
        subject: 'Your 1-on-1 is confirmed — Koblich Chronicles',
        heading: 'Your 1-on-1 is confirmed',
        bodyHtml: sessionConfirmationHtml({
          amount: `${paid?.value} ${paid?.currency_code}`,
          minutes: session.durationMinutes ?? ONE_ON_ONE_DEFAULTS.durationMinutes,
          orderId: order.id,
          paidAt: new Date().toISOString(),
          email: user.email,
        }),
        cta: { label: 'View your request', path: '/membership/one-on-one' },
        footer: contractFooter(),
      })

      return json({ session: sessionForMember(updated) })
    } catch (error) {
      req.payload.logger.error({ err: error }, `[membership] capture for session ${session.id} failed`)
      return json(
        { error: 'Could not confirm the payment with PayPal. If you were charged, it will be sorted out — please get in touch.' },
        502,
      )
    }
  },
}

/**
 * "Withdraw from contract" for a paid 1-on-1 that has not taken place yet:
 * the session is called off and the payment is refunded in full (by hand, in PayPal).
 */
const withdrawSessionEndpoint: Endpoint = {
  path: '/membership/sessions/:id/withdraw',
  method: 'post',
  handler: async (req) => {
    if (!req.user) return unauthorized()
    const user = req.user as unknown as User
    const session = await findOwnSession(req, user)
    if (!session) return json({ error: 'Request not found.' }, 404)
    if (session.status !== 'confirmed' || !session.paidAt) {
      return json(
        {
          error:
            session.status === 'completed'
              ? 'This session has already taken place, so it can no longer be withdrawn from.'
              : 'There is no paid session here to withdraw from.',
          code: 'withdrawal_closed',
        },
        409,
      )
    }

    const now = new Date().toISOString()
    const updated = await req.payload.update({
      collection: 'session-requests',
      id: session.id,
      data: { status: 'cancelled', withdrawnAt: now, refundedAt: null },
      overrideAccess: true,
      depth: 0,
    })

    const refundBy = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
    const amount = formatMoney(Number(session.price), session.currency ?? 'USD')
    notifyAdmin({
      req,
      subject: `REFUND DUE by ${formatLongDate(refundBy)}: ${describeUser(user)} called off a paid 1-on-1`,
      heading: 'A paid 1-on-1 was called off — refund due',
      intro: `${describeUser(user)} withdrew from a paid 1-on-1 before it took place. Refund the full payment by ${formatLongDate(refundBy)}: in PayPal open Activity, find the payment (order ${session.paypalOrderId ?? '—'}), choose "Refund this payment". Then fill in "Refund sent" on the request in the admin.`,
      rows: [
        { label: 'Amount', value: amount },
        { label: 'PayPal order', value: session.paypalOrderId },
        { label: 'Paid', value: session.paidAt },
        { label: 'Was scheduled for', value: session.scheduledAt },
        { label: 'Refund by', value: formatLongDate(refundBy) },
      ],
      ctaPath: `/admin/collections/session-requests/${session.id}`,
      ctaLabel: 'Open request',
    })
    void sendSessionWithdrawalAcknowledgment(req.payload, user, {
      receivedAt: now,
      amount,
      orderId: session.paypalOrderId ?? '',
    })

    return json({ session: sessionForMember(updated) })
  },
}

export const membershipEndpoints: Endpoint[] = [
  configEndpoint,
  meEndpoint,
  activateEndpoint,
  cancelEndpoint,
  withdrawEndpoint,
  runRemindersEndpoint,
  preferencesEndpoint,
  notesListEndpoint,
  noteDetailEndpoint,
  notePdfEndpoint,
  previewNotePdfEndpoint,
  questionsListEndpoint,
  questionsPdfEndpoint,
  askQuestionEndpoint,
  sessionInterestEndpoint,
  answerSessionInterestEndpoint,
  sessionsListEndpoint,
  requestSessionEndpoint,
  cancelSessionEndpoint,
  paySessionEndpoint,
  captureSessionEndpoint,
  withdrawSessionEndpoint,
]
