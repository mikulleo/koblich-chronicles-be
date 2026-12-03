import type { MembershipConfig, User } from '@/payload-types'

/**
 * Membership prices: the regular price, and the founding-member price offered to
 * the first members while it is switched on in Membership Settings.
 *
 * A PayPal plan has a fixed price, so each price has its own plan. A member keeps
 * paying the price of the plan they subscribed to; that price is stored on the
 * member when they subscribe, so emails and tallies never guess it from today's
 * settings.
 */

export type PaidPlan = 'monthly' | 'yearly'

export type Offer = {
  /** True while new members get the founding-member price */
  founding: boolean
  monthlyPrice: number
  yearlyPrice: number
  monthlyPlanId: string | null
  yearlyPlanId: string | null
  /** The regular price, shown next to the founding price */
  regular: { monthlyPrice: number; yearlyPrice: number }
}

const amount = (value: unknown): number => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

const foundingPrices = (config: MembershipConfig) => ({
  monthlyPrice: amount(config.founding?.monthlyPrice),
  yearlyPrice: amount(config.founding?.yearlyPrice),
})

/**
 * What someone who subscribes now pays. The founding price is offered only when it
 * is switched on AND both of its PayPal plans exist — otherwise the page would show
 * one price while PayPal charges another.
 */
export const currentOffer = (config: MembershipConfig): Offer => {
  const regular = { monthlyPrice: amount(config.monthlyPrice), yearlyPrice: amount(config.yearlyPrice) }
  const founding = foundingPrices(config)
  const foundingMonthlyPlanId = config.paypal?.foundingMonthlyPlanId || null
  const foundingYearlyPlanId = config.paypal?.foundingYearlyPlanId || null

  if (
    config.founding?.active &&
    founding.monthlyPrice > 0 &&
    founding.yearlyPrice > 0 &&
    foundingMonthlyPlanId &&
    foundingYearlyPlanId
  ) {
    return {
      founding: true,
      ...founding,
      monthlyPlanId: foundingMonthlyPlanId,
      yearlyPlanId: foundingYearlyPlanId,
      regular,
    }
  }
  return {
    founding: false,
    ...regular,
    monthlyPlanId: config.paypal?.monthlyPlanId || null,
    yearlyPlanId: config.paypal?.yearlyPlanId || null,
    regular,
  }
}

/**
 * Which of our plans a PayPal subscription is on, and at what price. Founding plans
 * are recognised even after the founding offer is switched off, so a late page
 * reload still activates a founding member correctly.
 */
export const matchPlan = (
  config: MembershipConfig,
  planId: string | null | undefined,
): { plan: PaidPlan; price: number; founding: boolean } | null => {
  if (!planId) return null
  const founding = foundingPrices(config)
  const paypal = config.paypal
  if (planId === paypal?.foundingMonthlyPlanId) return { plan: 'monthly', price: founding.monthlyPrice, founding: true }
  if (planId === paypal?.foundingYearlyPlanId) return { plan: 'yearly', price: founding.yearlyPrice, founding: true }
  if (planId === paypal?.monthlyPlanId) return { plan: 'monthly', price: amount(config.monthlyPrice), founding: false }
  if (planId === paypal?.yearlyPlanId) return { plan: 'yearly', price: amount(config.yearlyPrice), founding: false }
  return null
}

/**
 * The price this member pays per period. Members who subscribed before the price
 * was stored fall back to today's regular price.
 */
export const memberPrice = (
  membership: Pick<NonNullable<User['membership']>, 'plan' | 'price'> | null | undefined,
  config: MembershipConfig,
): number | null => {
  if (!membership) return null
  if (amount(membership.price) > 0) return amount(membership.price)
  if (membership.plan === 'yearly') return amount(config.yearlyPrice) || null
  if (membership.plan === 'monthly') return amount(config.monthlyPrice) || null
  return null
}
