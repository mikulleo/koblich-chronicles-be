import type { Payload } from 'payload'

import type { User } from '@/payload-types'

import { notifyAdmin } from '../utilities/adminNotifications'
import { withdrawalDeadline } from './legal'
import {
  cancelSubscription,
  getSubscription,
  getSubscriptionTransactions,
  type PayPalSubscriptionTransaction,
} from './paypal'

/**
 * Paid membership — who counts as a member, and keeping that in step with PayPal.
 *
 * The source of truth for paid members is the PayPal subscription. We do not
 * depend on webhooks: `users.membership` is a cache that is re-read from PayPal
 * whenever it looks stale (period ended, or not checked for a day). Admin-granted
 * memberships (`provider: manual`) are never synced.
 *
 * A refund or chargeback of the payment that paid for the current period (made in
 * PayPal, by the card's bank, … — anything other than "Withdraw from contract") is
 * picked up by the same sync: the subscription is cancelled and the access ends.
 */

/** Renewal payments can land a little late — don't lock a paying member out over it. */
const GRACE_MS = 3 * 24 * 60 * 60 * 1000
const RESYNC_AFTER_MS = 24 * 60 * 60 * 1000

export type MembershipStatus = 'none' | 'active' | 'cancelled' | 'past_due' | 'expired'

export type MembershipSummary = {
  isMember: boolean
  isAdmin: boolean
  status: MembershipStatus
  plan: 'monthly' | 'yearly' | 'complimentary' | null
  provider: 'paypal' | 'manual' | null
  startedAt: string | null
  /** Paid through / access until. Null for open-ended (complimentary) memberships. */
  currentPeriodEnd: string | null
  emailNotes: boolean
  /** Set while the member may still withdraw from the contract (14 days from subscribing). */
  canWithdrawUntil: string | null
  withdrawnAt: string | null
  /** The country the user chose at sign-up (ISO code) — some countries cannot subscribe */
  country: string | null
}

type MembershipFields = NonNullable<User['membership']>

const toTime = (value: unknown): number | null => {
  if (!value) return null
  const time = new Date(String(value)).getTime()
  return Number.isNaN(time) ? null : time
}

export const isAdminUser = (user: Pick<User, 'roles'> | null | undefined): boolean =>
  Boolean(user?.roles?.includes('admin'))

export const isActiveMember = (
  user: Pick<User, 'roles' | 'membership'> | null | undefined,
  now: number = Date.now(),
): boolean => {
  if (!user) return false
  if (isAdminUser(user)) return true

  const membership = user.membership
  if (!membership) return false

  const periodEnd = toTime(membership.currentPeriodEnd)

  if (membership.status === 'active') {
    // No end date = open-ended (complimentary / granted by hand)
    return periodEnd === null || periodEnd + GRACE_MS > now
  }
  // Cancelled members keep what they paid for until the period runs out
  if (membership.status === 'cancelled') {
    return periodEnd !== null && periodEnd > now
  }
  return false
}

/**
 * Until when this member may use the statutory right to withdraw from the current
 * subscription, or null when there is nothing (left) to withdraw from.
 */
export const withdrawalOpenUntil = (
  user: Pick<User, 'membership'>,
  now: number = Date.now(),
): Date | null => {
  const membership = user.membership
  if (!membership || membership.provider !== 'paypal' || !membership.paypalSubscriptionId) return null
  if (!['active', 'cancelled', 'past_due'].includes(membership.status ?? '')) return null

  const deadline = withdrawalDeadline(membership.subscriptionStartedAt)
  if (!deadline || deadline.getTime() <= now) return null

  // Already withdrew from this very subscription
  const withdrawn = toTime(membership.withdrawnAt)
  const started = toTime(membership.subscriptionStartedAt)
  if (withdrawn !== null && started !== null && withdrawn >= started) return null

  return deadline
}

export const summarizeMembership = (user: User): MembershipSummary => {
  const membership = user.membership
  return {
    isMember: isActiveMember(user),
    isAdmin: isAdminUser(user),
    status: (membership?.status as MembershipStatus | undefined) ?? 'none',
    plan: membership?.plan ?? null,
    provider: membership?.provider ?? null,
    startedAt: membership?.startedAt ?? null,
    currentPeriodEnd: membership?.currentPeriodEnd ?? null,
    emailNotes: membership?.emailNotes !== false,
    canWithdrawUntil: withdrawalOpenUntil(user)?.toISOString() ?? null,
    withdrawnAt: membership?.withdrawnAt ?? null,
    country: user.country ? String(user.country).toUpperCase() : null,
  }
}

const needsSync = (membership: MembershipFields | undefined | null, now: number): boolean => {
  if (!membership || membership.provider !== 'paypal' || !membership.paypalSubscriptionId) return false

  const periodEnd = toTime(membership.currentPeriodEnd)
  // Cancelled members keep access until the period ends — still worth checking for a refund
  if (membership.status === 'cancelled') {
    if (periodEnd === null || periodEnd <= now) return false
  } else if (membership.status !== 'active' && membership.status !== 'past_due') {
    return false
  } else if (periodEnd !== null && periodEnd <= now) {
    return true
  }

  const lastSynced = toTime(membership.lastSyncedAt)
  return lastSynced === null || now - lastSynced > RESYNC_AFTER_MS
}

const DAY_MS = 24 * 60 * 60 * 1000
/** Statuses of a payment that was taken and then given back in full */
const REVERSED_STATUSES = ['REFUNDED', 'REVERSED']
/** Statuses of a payment that was really taken (failed or pending attempts are skipped) */
const TAKEN_STATUSES = ['COMPLETED', 'PARTIALLY_REFUNDED', ...REVERSED_STATUSES]

/**
 * The payment that paid for the current period, if it has been refunded in full or
 * charged back. Null when it stands, or when PayPal cannot be asked right now.
 */
const findReversedLastPayment = async (
  payload: Payload,
  subscriptionId: string,
  startTime: string | undefined,
  now: number,
): Promise<PayPalSubscriptionTransaction | null> => {
  try {
    // A yearly plan pays once a year; look a little further back than that
    const from = Math.max(toTime(startTime) ?? 0, now - 400 * DAY_MS) - DAY_MS
    const transactions = await getSubscriptionTransactions(
      subscriptionId,
      new Date(from),
      new Date(now + DAY_MS),
    )
    const last = transactions
      .filter((t) => TAKEN_STATUSES.includes(String(t.status).toUpperCase()))
      .sort((x, y) => (toTime(y.time) ?? 0) - (toTime(x.time) ?? 0))[0]
    return last && REVERSED_STATUSES.includes(String(last.status).toUpperCase()) ? last : null
  } catch (error) {
    payload.logger.error({ err: error }, `[membership] reading payments of ${subscriptionId} failed`)
    return null
  }
}

/** The paid period was given back: stop the subscription, end the access, tell the admin. */
const endForReversedPayment = async (
  payload: Payload,
  user: User,
  paypalStatus: string,
  payment: PayPalSubscriptionTransaction,
  now: number,
): Promise<User> => {
  const membership = user.membership as MembershipFields
  const subscriptionId = membership.paypalSubscriptionId as string

  let cancelled = paypalStatus !== 'ACTIVE' && paypalStatus !== 'SUSPENDED'
  if (!cancelled) {
    try {
      await cancelSubscription(subscriptionId, 'The payment for the current period was refunded or reversed')
      cancelled = true
    } catch (error) {
      payload.logger.error({ err: error }, `[membership] could not cancel ${subscriptionId} after a refund`)
    }
  }

  const nowIso = new Date(now).toISOString()
  const updated = (await payload.update({
    collection: 'users',
    id: user.id,
    data: {
      membership: {
        ...membership,
        status: 'expired',
        currentPeriodEnd: nowIso,
        refundedAt: membership.refundedAt || payment.time || nowIso,
        lastSyncedAt: nowIso,
      },
    },
    overrideAccess: true,
    depth: 0,
  })) as User

  const who = user.name ? `${user.name} (${user.email})` : user.email
  const amount = payment.amount_with_breakdown?.gross_amount
  const chargeback = String(payment.status).toUpperCase() === 'REVERSED'
  notifyAdmin({
    req: { payload },
    subject: cancelled
      ? `Membership ended: ${who} — payment ${chargeback ? 'charged back' : 'refunded'}`
      : `ACTION NEEDED: cancel PayPal subscription ${subscriptionId} by hand`,
    heading: chargeback ? 'A membership payment was charged back' : 'A membership payment was refunded',
    intro: `The payment that paid for ${who}'s current period was ${
      chargeback ? 'charged back by their bank' : 'refunded in full'
    }, so their access has ended${
      cancelled
        ? ' and the subscription is cancelled at PayPal, so it will not charge again.'
        : '. PayPal could not be reached to cancel the subscription — cancel it in PayPal now so it does not charge again.'
    } If they should keep the membership anyway, give them a complimentary one in the admin.`,
    rows: [
      { label: 'Plan', value: membership.plan },
      { label: 'Payment', value: payment.id },
      { label: 'Amount', value: amount ? `${amount.value} ${amount.currency_code}` : undefined },
      { label: 'PayPal status', value: payment.status },
      { label: 'PayPal subscription', value: subscriptionId },
    ],
    ctaPath: `/admin/collections/users/${user.id}`,
    ctaLabel: 'Open member',
  })

  return updated
}

/**
 * Re-reads the user's PayPal subscription and updates the cached membership.
 * Never throws: if PayPal is unreachable the cached state stays as it is.
 */
export const syncMembership = async (
  payload: Payload,
  user: User,
  { force = false }: { force?: boolean } = {},
): Promise<User> => {
  const membership = user.membership
  const now = Date.now()
  if (!membership?.paypalSubscriptionId || membership.provider !== 'paypal') return user
  if (!force && !needsSync(membership, now)) return user

  try {
    const subscription = await getSubscription(membership.paypalSubscriptionId)
    const nextBilling = subscription.billing_info?.next_billing_time ?? null

    let status: MembershipStatus = (membership.status as MembershipStatus) ?? 'none'
    let currentPeriodEnd = membership.currentPeriodEnd ?? null

    switch (subscription.status) {
      case 'ACTIVE':
        status = 'active'
        if (nextBilling) currentPeriodEnd = nextBilling
        break
      case 'SUSPENDED':
        status = 'past_due'
        break
      case 'CANCELLED':
        // PayPal drops next_billing_time on cancel; the cached period end is what was paid for
        status = 'cancelled'
        break
      case 'EXPIRED':
        status = 'expired'
        break
      default:
        // APPROVAL_PENDING / APPROVED — not paid yet, leave as is
        break
    }

    if (status === 'active' || status === 'past_due' || status === 'cancelled') {
      const reversed = await findReversedLastPayment(payload, membership.paypalSubscriptionId, subscription.start_time, now)
      if (reversed) {
        return await endForReversedPayment(payload, user, subscription.status, reversed, now)
      }
    }

    return (await payload.update({
      collection: 'users',
      id: user.id,
      data: {
        membership: {
          ...membership,
          status,
          currentPeriodEnd,
          lastSyncedAt: new Date(now).toISOString(),
        },
      },
      overrideAccess: true,
      depth: 0,
    })) as User
  } catch (error) {
    payload.logger.error({ err: error }, `[membership] PayPal sync failed for user ${user.id}`)
    return user
  }
}

/** All users who should currently receive member emails (synced with PayPal first). */
export const findActiveMembers = async (payload: Payload): Promise<User[]> => {
  const result = await payload.find({
    collection: 'users',
    where: { 'membership.status': { in: ['active', 'cancelled', 'past_due'] } },
    limit: 0,
    pagination: false,
    depth: 0,
    overrideAccess: true,
  })

  const members: User[] = []
  for (const doc of result.docs) {
    const synced = await syncMembership(payload, doc as User)
    if (isActiveMember(synced)) members.push(synced)
  }
  return members
}
