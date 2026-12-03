/**
 * The seller's identity and the contract facts that member emails must repeat
 * (confirmation of the contract, withdrawal acknowledgment, renewal reminder).
 * Same details as the public Terms page — if they change there, change them here.
 */

export const SELLER = {
  name: 'Leoš Mikulka',
  ico: '23078928',
  address: 'Krajinova 1006/88, 674 01 Třebíč, Czech Republic',
  email: 'mikulkal@atlas.cz',
} as const

/** Date of the Terms of Service the checkout shows. Bump together with the Terms page. */
export const CURRENT_TERMS_VERSION = '2026-12-01'

/** A consumer may withdraw from a new subscription within 14 days, no reason needed. */
export const WITHDRAWAL_DAYS = 14

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Last moment the withdrawal function accepts a withdrawal. The legal period is 14 days
 * counted from the day after the contract was made; one extra day keeps anyone in a
 * later time zone (or clicking late on the last evening) on the safe side.
 */
export const withdrawalDeadline = (subscriptionStartedAt: unknown): Date | null => {
  if (!subscriptionStartedAt) return null
  const start = new Date(String(subscriptionStartedAt)).getTime()
  if (Number.isNaN(start)) return null
  return new Date(start + (WITHDRAWAL_DAYS + 1) * DAY_MS)
}

export const formatMoney = (amount: number, currency: string): string => {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount)
  } catch {
    return `${amount} ${currency}`
  }
}

export const formatLongDate = (value: unknown): string => {
  const date = new Date(String(value))
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/Prague',
  }).format(date)
}

export const formatDateTime = (value: unknown): string => {
  const date = new Date(String(value))
  if (Number.isNaN(date.getTime())) return ''
  return `${new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Prague',
  }).format(date)} (Prague time)`
}

/** Seller block for the foot of contract emails. */
export const sellerHtml = (): string =>
  `${SELLER.name}, self-employed, entered in the Czech Trade Register, business ID (IČO) ${SELLER.ico}, ${SELLER.address} &middot; ${SELLER.email}`
