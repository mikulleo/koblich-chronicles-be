/**
 * The two things about the membership that are announced ahead of time:
 * how long an answer in the Q&A takes, and what a 1-on-1 costs.
 */

/** Used until a price / length is saved in Membership Settings */
export const ONE_ON_ONE_DEFAULTS = { price: 250, durationMinutes: 60 } as const

/** Questions are usually answered within a week — and within this many days at the latest */
export const DEFAULT_ANSWER_WITHIN_DAYS = 14

export const answerWithinDays = (value: unknown): number => {
  const days = Math.round(Number(value))
  return Number.isFinite(days) && days >= 1 ? days : DEFAULT_ANSWER_WITHIN_DAYS
}
