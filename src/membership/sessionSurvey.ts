/**
 * 1-on-1 sessions are not sold straight away: first a short survey finds out whether
 * anyone would use one and what it would be worth to them. Membership Settings decides
 * what the 1-on-1 page shows — the survey, the request form, or nothing.
 */

export type OneOnOneMode = 'survey' | 'requests' | 'off'

export const oneOnOneMode = (value: unknown): OneOnOneMode =>
  value === 'requests' || value === 'off' ? value : 'survey'

export const WOULD_USE_OPTIONS = [
  { value: 'yes', label: 'Yes' },
  { value: 'maybe', label: 'Maybe' },
  { value: 'no', label: 'No' },
] as const

/** What 60 minutes would be worth to them, in US dollars */
export const PRICE_RANGE_OPTIONS = [
  { value: 'under_50', label: 'Less than $50' },
  { value: '50_99', label: '$50 – $99' },
  { value: '100_149', label: '$100 – $149' },
  { value: '150_249', label: '$150 – $249' },
  { value: '250_plus', label: '$250 or more' },
] as const

/** Where on the site the answer was given */
export const SURVEY_SOURCE_OPTIONS = [
  { value: 'trades', label: 'Trades page' },
  { value: 'one_on_one', label: '1-on-1 page' },
] as const

export type SurveySource = (typeof SURVEY_SOURCE_OPTIONS)[number]['value']

export const parseSurveySource = (value: unknown): SurveySource | null =>
  SURVEY_SOURCE_OPTIONS.find((option) => option.value === value)?.value ?? null

/** The random ID a browser keeps so a visitor without an account answers only once. */
export const parseVisitorKey = (value: unknown): string | null =>
  typeof value === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(value) ? value : null

export type WouldUse = (typeof WOULD_USE_OPTIONS)[number]['value']
export type PriceRange = (typeof PRICE_RANGE_OPTIONS)[number]['value']

export const parseWouldUse = (value: unknown): WouldUse | null =>
  WOULD_USE_OPTIONS.find((option) => option.value === value)?.value ?? null

export const parsePriceRange = (value: unknown): PriceRange | null =>
  PRICE_RANGE_OPTIONS.find((option) => option.value === value)?.value ?? null

interface Answer {
  wouldUse: string
  priceRange?: string | null
  isMember?: boolean | null
  user?: unknown
}

/**
 * The readout for the admin: how many said what, how many of those were paying members,
 * and how many answered while signed in (the rest came from visitors without an account).
 */
export const summarizeAnswers = (answers: Answer[]) => {
  const tally = (matching: Answer[]) => ({
    count: matching.length,
    members: matching.filter((answer) => answer.isMember).length,
  })
  // "No" carries no price; only people who might book one are asked what they would pay
  const interested = answers.filter((answer) => answer.wouldUse !== 'no')
  return {
    ...tally(answers),
    accounts: answers.filter((answer) => answer.user != null).length,
    wouldUse: WOULD_USE_OPTIONS.map((option) => ({
      ...option,
      ...tally(answers.filter((answer) => answer.wouldUse === option.value)),
    })),
    priceRanges: PRICE_RANGE_OPTIONS.map((option) => ({
      ...option,
      ...tally(interested.filter((answer) => answer.priceRange === option.value)),
    })),
  }
}
