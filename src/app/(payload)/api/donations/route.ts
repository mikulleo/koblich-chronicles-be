// src/app/(payload)/api/donations/route.ts
//
// Records a donation that the visitor has already paid through the PayPal button.
//
// The site sends the PayPal order ID after the payment went through. Nothing the
// browser says is trusted: the order is looked up at PayPal, and the amount, currency
// and status come from there.
//
// (Earlier this route ignored the order ID and opened a brand-new, never-paid PayPal
// order on every call, then saved that one — which is why every donation sat at
// "initiated" forever, and why anyone could create PayPal orders and donation rows
// at will.)
import { getPayload } from 'payload'
import config from '@payload-config'

import { getOrder, PayPalError } from '@/membership/paypal'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
}

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: corsHeaders })

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

const CURRENCIES = ['CZK', 'EUR', 'USD'] as const
type Currency = (typeof CURRENCIES)[number]

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: { ...corsHeaders, 'Access-Control-Max-Age': '86400' },
  })
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
    const orderId = text(body?.paymentId, 64)

    if (!orderId || !/^[A-Za-z0-9-]+$/.test(orderId)) {
      return json({ success: false, error: 'Missing PayPal order ID' }, 400)
    }

    let order
    try {
      order = await getOrder(orderId)
    } catch (err) {
      if (err instanceof PayPalError && err.status === 404) {
        return json({ success: false, error: 'Unknown PayPal order' }, 404)
      }
      throw err
    }

    const unit = order.purchase_units?.[0]
    const capture = unit?.payments?.captures?.[0]
    const paid = capture?.amount ?? unit?.amount
    const amount = Number(paid?.value)
    const currency = paid?.currency_code as Currency | undefined

    // A 1-on-1 session payment is not a donation
    if (unit?.custom_id?.startsWith('session-')) {
      return json({ success: false, error: 'This payment is not a donation' }, 400)
    }
    if (!Number.isFinite(amount) || amount < 1 || !currency || !CURRENCIES.includes(currency)) {
      return json({ success: false, error: 'Unexpected payment details' }, 422)
    }

    // An invalid address would fail validation and lose the whole record
    const rawEmail = text(body?.donorEmail, 200)
    const donorEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : ''

    const status = order.status === 'COMPLETED' ? 'completed' : 'initiated'
    const payload = await getPayload({ config })

    // One record per PayPal order, however often the page calls us
    const existing = await payload.find({
      collection: 'donations',
      where: { paymentId: { equals: order.id } },
      limit: 1,
      depth: 0,
    })
    const previous = existing.docs[0]

    if (previous) {
      if (previous.status !== 'completed' && status === 'completed') {
        await payload.update({
          collection: 'donations',
          id: previous.id,
          data: { status },
        })
      }
      return json({ success: true, donationId: previous.id, status })
    }

    const donation = await payload.create({
      collection: 'donations',
      data: {
        amount,
        currency,
        status,
        transactionId: capture?.id ?? order.id,
        paymentId: order.id,
        donor: {
          name: text(body?.donorName, 120) || 'Anonymous',
          email: donorEmail,
          message: text(body?.message, 2000),
        },
        metadata: { order },
      },
    })

    return json({ success: true, donationId: donation.id, status })
  } catch (error) {
    console.error('Donation recording error:', error)
    return json({ success: false, error: 'Failed to record donation' }, 500)
  }
}
