import type { Payload } from 'payload'

import type { User } from '@/payload-types'

import { sendRenewalReminder } from './contractEmails'
import { memberPrice } from './pricing'
import { isActiveMember, syncMembership } from './state'

/**
 * Yearly plans get one reminder email before they renew — roughly a month ahead,
 * so nobody is surprised by a charge for another year (and several consumer laws
 * ask for exactly this on annual subscriptions).
 *
 * Runs inside the server process a few minutes after start and then twice a day.
 * `membership.renewalReminderFor` remembers which renewal date was already
 * announced, so restarts and repeated runs never send it twice.
 */

const DAY_MS = 24 * 60 * 60 * 1000
const REMIND_FROM_DAYS = 30
const REMIND_UNTIL_DAYS = 2
const FIRST_RUN_MS = 5 * 60 * 1000
const INTERVAL_MS = 12 * 60 * 60 * 1000

const state = globalThis as typeof globalThis & { __membershipSchedulerStarted?: boolean }

const sameMoment = (a: unknown, b: unknown): boolean =>
  Boolean(a) && Boolean(b) && new Date(String(a)).getTime() === new Date(String(b)).getTime()

export const sendDueRenewalReminders = async (
  payload: Payload,
  now: number = Date.now(),
): Promise<number> => {
  const due = await payload.find({
    collection: 'users',
    where: {
      and: [
        { 'membership.status': { equals: 'active' } },
        { 'membership.plan': { equals: 'yearly' } },
        { 'membership.provider': { equals: 'paypal' } },
        {
          'membership.currentPeriodEnd': {
            less_than_equal: new Date(now + REMIND_FROM_DAYS * DAY_MS).toISOString(),
          },
        },
        {
          'membership.currentPeriodEnd': {
            greater_than: new Date(now + REMIND_UNTIL_DAYS * DAY_MS).toISOString(),
          },
        },
      ],
    },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })
  if (due.docs.length === 0) return 0

  const config = await payload.findGlobal({ slug: 'membership-config', depth: 0, overrideAccess: true })
  let sent = 0

  for (const doc of due.docs) {
    try {
      // Ask PayPal first: the member may have cancelled there, or already renewed
      const user = await syncMembership(payload, doc as User, { force: true })
      const membership = user.membership
      const renewsAt = membership?.currentPeriodEnd
      if (!membership || !renewsAt || membership.status !== 'active' || !isActiveMember(user)) continue

      const untilRenewal = new Date(renewsAt).getTime() - now
      if (untilRenewal > REMIND_FROM_DAYS * DAY_MS || untilRenewal <= REMIND_UNTIL_DAYS * DAY_MS) continue
      if (sameMoment(membership.renewalReminderFor, renewsAt)) continue

      // Claim it before sending, so a crash in between can only lose a reminder, never repeat one
      await payload.update({
        collection: 'users',
        id: user.id,
        data: { membership: { ...membership, renewalReminderFor: renewsAt } },
        overrideAccess: true,
        depth: 0,
      })
      const ok = await sendRenewalReminder(payload, user, {
        price: memberPrice(membership, config) ?? Number(config.yearlyPrice),
        currency: config.currency ?? 'USD',
        renewsAt,
      })
      if (ok) sent++
    } catch (error) {
      payload.logger.error({ err: error }, `[membership] renewal reminder failed for user ${doc.id}`)
    }
  }

  if (sent > 0) payload.logger.info(`[membership] sent ${sent} yearly renewal reminder(s)`)
  return sent
}

export function startMembershipScheduler(payload: Payload): void {
  // Never during `next build`, and only once per process
  if (state.__membershipSchedulerStarted || process.env.NEXT_PHASE === 'phase-production-build') return
  state.__membershipSchedulerStarted = true

  const run = () => {
    sendDueRenewalReminders(payload).catch((error) =>
      payload.logger.error({ err: error }, '[membership] renewal reminder run failed'),
    )
  }
  // unref: don't keep CLI processes (e.g. `payload migrate`) alive just for these timers
  setTimeout(run, FIRST_RUN_MS).unref()
  setInterval(run, INTERVAL_MS).unref()
}
