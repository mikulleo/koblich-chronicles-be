/**
 * PayPal REST calls used by the membership: subscriptions (monthly / yearly plan)
 * and one-off orders (an approved 1-on-1 session).
 *
 * Uses the same PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET as donations. Set
 * PAYPAL_ENV=sandbox to talk to the sandbox instead of the live API.
 */

const apiBase = (): string => {
  // PAYPAL_API_BASE points the calls at a stand-in server (local testing only)
  if (process.env.PAYPAL_API_BASE) return process.env.PAYPAL_API_BASE.replace(/\/$/, '')
  return process.env.PAYPAL_ENV === 'sandbox'
    ? 'https://api-m.sandbox.paypal.com'
    : 'https://api-m.paypal.com'
}

export class PayPalError extends Error {
  status: number
  details: unknown
  constructor(message: string, status: number, details: unknown) {
    super(message)
    this.name = 'PayPalError'
    this.status = status
    this.details = details
  }
}

let cachedToken: { value: string; expiresAt: number } | null = null

const getAccessToken = async (): Promise<string> => {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value

  const clientId = process.env.PAYPAL_CLIENT_ID
  const secret = process.env.PAYPAL_CLIENT_SECRET
  if (!clientId || !secret) throw new PayPalError('PayPal credentials are not configured', 500, null)

  const response = await fetch(`${apiBase()}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  })
  const data = (await response.json().catch(() => null)) as {
    access_token?: string
    expires_in?: number
  } | null
  if (!response.ok || !data?.access_token) {
    throw new PayPalError('Could not authenticate with PayPal', response.status, data)
  }

  cachedToken = {
    value: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 300) * 1000,
  }
  return cachedToken.value
}

const paypalFetch = async <T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> => {
  const token = await getAccessToken()
  const response = await fetch(`${apiBase()}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })

  if (response.status === 204) return undefined as T
  const data = (await response.json().catch(() => null)) as T
  if (!response.ok) {
    throw new PayPalError(`PayPal ${init.method ?? 'GET'} ${path} failed`, response.status, data)
  }
  return data
}

// ---------------------------------------------------------------- subscriptions

export type PayPalSubscription = {
  id: string
  plan_id: string
  status: 'APPROVAL_PENDING' | 'APPROVED' | 'ACTIVE' | 'SUSPENDED' | 'CANCELLED' | 'EXPIRED'
  custom_id?: string
  start_time?: string
  subscriber?: { email_address?: string }
  billing_info?: {
    next_billing_time?: string
    last_payment?: { amount?: { currency_code: string; value: string }; time?: string }
  }
}

export const getSubscription = (subscriptionId: string): Promise<PayPalSubscription> =>
  paypalFetch<PayPalSubscription>(
    `/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}`,
  )

export const cancelSubscription = (subscriptionId: string, reason: string): Promise<void> =>
  paypalFetch<void>(`/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, {
    method: 'POST',
    body: { reason },
  })

export type PayPalSubscriptionTransaction = {
  id: string
  /** COMPLETED, PENDING, DECLINED, REFUNDED, PARTIALLY_REFUNDED, … */
  status: string
  time?: string
  amount_with_breakdown?: { gross_amount?: { currency_code: string; value: string } }
}

/** The payments of a subscription between two moments (refunds show up as the payment's status). */
export const getSubscriptionTransactions = async (
  subscriptionId: string,
  from: Date,
  to: Date,
): Promise<PayPalSubscriptionTransaction[]> => {
  const query = new URLSearchParams({ start_time: from.toISOString(), end_time: to.toISOString() })
  const data = await paypalFetch<{ transactions?: PayPalSubscriptionTransaction[] }>(
    `/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}/transactions?${query}`,
  )
  return data?.transactions ?? []
}

export const createProduct =(name: string, description: string): Promise<{ id: string }> =>
  paypalFetch<{ id: string }>('/v1/catalogs/products', {
    method: 'POST',
    body: { name, description, type: 'SERVICE' },
  })

export const createPlan = (args: {
  productId: string
  name: string
  description: string
  interval: 'MONTH' | 'YEAR'
  price: number
  currency: string
}): Promise<{ id: string }> =>
  paypalFetch<{ id: string }>('/v1/billing/plans', {
    method: 'POST',
    body: {
      product_id: args.productId,
      name: args.name,
      description: args.description,
      status: 'ACTIVE',
      billing_cycles: [
        {
          frequency: { interval_unit: args.interval, interval_count: 1 },
          tenure_type: 'REGULAR',
          sequence: 1,
          total_cycles: 0, // until cancelled
          pricing_scheme: {
            fixed_price: { value: args.price.toFixed(2), currency_code: args.currency },
          },
        },
      ],
      payment_preferences: {
        auto_bill_outstanding: true,
        payment_failure_threshold: 2,
      },
    },
  })

// ---------------------------------------------------------------------- orders

export type PayPalOrder = {
  id: string
  status: 'CREATED' | 'SAVED' | 'APPROVED' | 'VOIDED' | 'COMPLETED' | 'PAYER_ACTION_REQUIRED'
  links?: { rel: string; href: string }[]
  purchase_units?: {
    custom_id?: string
    amount?: { currency_code: string; value: string }
    payments?: {
      captures?: {
        id: string
        status: string
        custom_id?: string
        amount?: { currency_code: string; value: string }
      }[]
    }
  }[]
}

export const createOrder = (args: {
  amount: number
  currency: string
  description: string
  customId: string
  returnUrl: string
  cancelUrl: string
}): Promise<PayPalOrder> =>
  paypalFetch<PayPalOrder>('/v2/checkout/orders', {
    method: 'POST',
    body: {
      intent: 'CAPTURE',
      purchase_units: [
        {
          description: args.description.slice(0, 127),
          custom_id: args.customId,
          amount: { currency_code: args.currency, value: args.amount.toFixed(2) },
        },
      ],
      application_context: {
        brand_name: 'Koblich Chronicles',
        shipping_preference: 'NO_SHIPPING',
        user_action: 'PAY_NOW',
        return_url: args.returnUrl,
        cancel_url: args.cancelUrl,
      },
    },
  })

export const getOrder = (orderId: string): Promise<PayPalOrder> =>
  paypalFetch<PayPalOrder>(`/v2/checkout/orders/${encodeURIComponent(orderId)}`)

export const captureOrder = (orderId: string): Promise<PayPalOrder> =>
  paypalFetch<PayPalOrder>(`/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
    method: 'POST',
    body: {},
  })
