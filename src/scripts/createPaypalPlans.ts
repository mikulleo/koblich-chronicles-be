/**
 * Creates the PayPal product + the billing plans for the membership, using the
 * prices from Membership Settings, and writes the new plan IDs back into
 * Membership Settings:
 *  - regular monthly and yearly plans (always)
 *  - founding-member monthly and yearly plans (when both founding prices are set)
 *
 *   pnpm paypal:create-plans
 *
 * Run it once before launch, and again whenever you change a price (PayPal plans
 * have a fixed price; existing members stay on the plan they subscribed to, and
 * keep being recognised by the price stored on their account).
 * Talks to live PayPal unless PAYPAL_ENV=sandbox.
 */
import { getPayload } from 'payload'
import config from '@payload-config'

import { createPlan, createProduct } from '../membership/paypal'

const run = async () => {
  const payload = await getPayload({ config })
  const settings = await payload.findGlobal({ slug: 'membership-config', depth: 0 })

  const currency = settings.currency ?? 'USD'
  const monthlyPrice = Number(settings.monthlyPrice)
  const yearlyPrice = Number(settings.yearlyPrice)
  if (!(monthlyPrice > 0) || !(yearlyPrice > 0)) {
    throw new Error('Set the monthly and yearly price in Membership Settings first.')
  }
  const foundingMonthly = Number(settings.founding?.monthlyPrice)
  const foundingYearly = Number(settings.founding?.yearlyPrice)
  const withFounding = foundingMonthly > 0 && foundingYearly > 0

  const environment = process.env.PAYPAL_ENV === 'sandbox' ? 'SANDBOX' : 'LIVE'
  console.log(`Creating PayPal plans (${environment}):`)
  console.log(`  regular:  ${monthlyPrice} ${currency}/month, ${yearlyPrice} ${currency}/year`)
  if (withFounding) {
    console.log(`  founding: ${foundingMonthly} ${currency}/month, ${foundingYearly} ${currency}/year`)
  }

  const product = await createProduct(
    'Koblich Chronicles Membership',
    'Weekly market note, written Q&A and 1-on-1 requests.',
  )
  const plan = (name: string, interval: 'MONTH' | 'YEAR', price: number) =>
    createPlan({
      productId: product.id,
      name,
      description: interval === 'MONTH' ? 'Billed every month until cancelled.' : 'Billed every year until cancelled.',
      interval,
      price,
      currency,
    })

  const monthly = await plan('Koblich Chronicles Membership — monthly', 'MONTH', monthlyPrice)
  const yearly = await plan('Koblich Chronicles Membership — yearly', 'YEAR', yearlyPrice)
  const founding = withFounding
    ? {
        monthly: await plan('Koblich Chronicles Membership — monthly, founding member', 'MONTH', foundingMonthly),
        yearly: await plan('Koblich Chronicles Membership — yearly, founding member', 'YEAR', foundingYearly),
      }
    : null

  await payload.updateGlobal({
    slug: 'membership-config',
    data: {
      paypal: {
        monthlyPlanId: monthly.id,
        yearlyPlanId: yearly.id,
        foundingMonthlyPlanId: founding?.monthly.id ?? null,
        foundingYearlyPlanId: founding?.yearly.id ?? null,
      },
    },
  })

  console.log(`Product: ${product.id}`)
  console.log(`Regular monthly plan:  ${monthly.id}`)
  console.log(`Regular yearly plan:   ${yearly.id}`)
  if (founding) {
    console.log(`Founding monthly plan: ${founding.monthly.id}`)
    console.log(`Founding yearly plan:  ${founding.yearly.id}`)
  }
  console.log('Saved to Membership Settings.')
  process.exit(0)
}

// Top-level await is required: `payload run` calls process.exit(0) as soon as this
// module finishes loading, so a detached promise would be killed at the first await
// (the script would print nothing and create nothing).
try {
  await run()
} catch (error) {
  console.error('Creating PayPal plans failed:', (error as { details?: unknown })?.details ?? error)
  process.exit(1)
}
