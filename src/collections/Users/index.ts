import type { CollectionConfig, CollectionSlug } from 'payload'

import { isAdmin } from '../../access/adminOnly'
import { selfOrAdmin } from '../../access/selfOrAdmin'
import { userEngagementStats } from '../../endpoints/userEngagementStats'
import { cancelSubscription } from '../../membership/paypal'

// Collections whose documents belong to one user and are removed with the account
const USER_OWNED_COLLECTIONS = [
  'discipline-log',
  'discipline-rules',
  'mental-check-ins',
  'mindset-journal',
  'mindset-evaluations',
  'trade-submissions',
  'gym-activity',
  'member-questions',
  'session-requests',
  'session-interest',
] as const satisfies readonly CollectionSlug[]

export const Users: CollectionConfig = {
  slug: 'users',
  access: {
    // Sign-up is public, so "logged in" must not mean "trusted": the admin panel is
    // for admins, and a user can only read / change / delete their own account.
    admin: isAdmin,
    create: () => true,
    delete: selfOrAdmin,
    read: selfOrAdmin,
    update: selfOrAdmin,
  },
  admin: {
    defaultColumns: ['name', 'email', 'membership.status', 'membership.plan'],
    useAsTitle: 'name',
  },
  endpoints: [userEngagementStats],
  auth: {
    forgotPassword: {
      generateEmailHTML: (args) => {
        const resetURL = `https://www.koblich-chronicles.com/reset-password?token=${args?.token ?? ''}`
        return `
          <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 560px; margin: 0 auto; padding: 32px 24px; color: #1a1a2e;">
            <div style="text-align: center; margin-bottom: 32px;">
              <h1 style="font-size: 28px; font-weight: 700; color: #082d7d; margin: 0;">Koblich Chronicles</h1>
              <p style="color: #64748b; font-size: 14px; margin-top: 4px;">Trading Gym</p>
            </div>

            <h2 style="font-size: 20px; font-weight: 600; margin-bottom: 16px;">Reset your password</h2>

            <p style="font-size: 15px; line-height: 1.7; color: #334155;">
              We received a request to reset your password. Click the button below to choose a new one.
            </p>

            <div style="text-align: center; margin: 32px 0;">
              <a href="${resetURL}" style="display: inline-block; background-color: #082d7d; color: #ffffff; font-weight: 600; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-size: 15px;">
                Reset Password
              </a>
            </div>

            <p style="font-size: 14px; color: #64748b; line-height: 1.6;">
              If you didn&rsquo;t request this, you can safely ignore this email. The link will expire in 1 hour.
            </p>

            <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
            <p style="font-size: 12px; color: #94a3b8; text-align: center;">
              You received this because a password reset was requested for your account at koblich-chronicles.com
            </p>
          </div>
        `
      },
      generateEmailSubject: () => 'Reset your password — Koblich Chronicles',
    },
  },
  hooks: {
    beforeChange: [
      ({ req, operation, data, originalDoc }) => {
        // On public registration (no user logged in), force 'user' role
        if (operation === 'create' && !req.user) {
          data.roles = ['user']
        }
        // Prevent non-admins from escalating to admin: keep whatever roles they had.
        // (Deleting the key instead fails the "roles is required" validation, which
        // made every self-edit of an account return 400.)
        if (operation === 'update' && req.user) {
          const userRoles = req.user.roles as string[] | undefined
          if (!userRoles?.includes('admin')) {
            data.roles = originalDoc?.roles ?? ['user']
          }
        }
        return data
      },
    ],
    beforeDelete: [
      async ({ id, req }) => {
        // Everything the person wrote or logged goes with the account. Every one of these
        // tables has a required user column, so leaving rows behind also made the database
        // reject the delete itself ("Delete account" failed for anyone who had used the gym).
        // Order matters: discipline logs point at discipline rules.
        for (const collection of USER_OWNED_COLLECTIONS) {
          await req.payload.delete({
            collection,
            where: { user: { equals: id } },
            overrideAccess: true,
            req,
          })
        }
        // Deleting the account must not leave a PayPal subscription billing forever.
        try {
          const user = await req.payload.findByID({
            collection: 'users',
            id,
            depth: 0,
            overrideAccess: true,
          })
          const membership = user.membership
          if (
            membership?.provider === 'paypal' &&
            membership.paypalSubscriptionId &&
            (membership.status === 'active' || membership.status === 'past_due')
          ) {
            await cancelSubscription(membership.paypalSubscriptionId, 'Account deleted')
          }
        } catch (err) {
          req.payload.logger.error(
            `Could not cancel the PayPal subscription of deleted user ${id}: ${err}`,
          )
        }
      },
    ],
    afterChange: [
      async ({ doc, operation, req }) => {
        if (operation !== 'create') return doc

        const userName = doc.name || 'there'
        try {
          await req.payload.sendEmail({
            to: doc.email,
            subject: 'Welcome to Koblich Chronicles!',
            html: `
              <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 560px; margin: 0 auto; padding: 32px 24px; color: #1a1a2e;">
                <div style="text-align: center; margin-bottom: 32px;">
                  <h1 style="font-size: 28px; font-weight: 700; color: #082d7d; margin: 0;">Koblich Chronicles</h1>
                  <p style="color: #64748b; font-size: 14px; margin-top: 4px;">Trading Gym</p>
                </div>

                <h2 style="font-size: 20px; font-weight: 600; margin-bottom: 16px;">Welcome aboard, ${userName}!</h2>

                <p style="font-size: 15px; line-height: 1.7; color: #334155;">
                  Your account has been created. You now have access to the <strong>Trading Gym</strong>, including:
                </p>

                <ul style="font-size: 15px; line-height: 2; color: #334155; padding-left: 20px;">
                  <li><strong>Trade Replay</strong> &mdash; replay real trades candle-by-candle and test your own decisions</li>
                  <li><strong>Mental Edge</strong> &mdash; daily check-ins, journaling, discipline tracking, and AI-powered insights</li>
                </ul>

                <div style="text-align: center; margin: 32px 0;">
                  <a href="https://www.koblich-chronicles.com/gym" style="display: inline-block; background-color: #082d7d; color: #ffffff; font-weight: 600; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-size: 15px;">
                    Open Trading Gym
                  </a>
                </div>

                <p style="font-size: 14px; color: #64748b; line-height: 1.6;">
                  If you have any questions or feedback, reach out on
                  <a href="https://x.com/mikulkal" style="color: #082d7d; text-decoration: none; font-weight: 500;">X @mikulkal</a>.
                </p>

                <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
                <p style="font-size: 12px; color: #94a3b8; text-align: center;">
                  You received this because you signed up at koblich-chronicles.com
                </p>
              </div>
            `,
          })
        } catch (err) {
          req.payload.logger.error(`Failed to send welcome email to ${doc.email}: ${err}`)
        }

        return doc
      },
    ],
  },
  fields: [
    {
      name: 'name',
      type: 'text',
    },
    {
      name: 'country',
      type: 'text',
      label: 'Country',
      admin: {
        description: 'ISO country code (e.g. US, GB, CZ)',
      },
    },
    {
      name: 'roles',
      type: 'select',
      hasMany: true,
      options: [
        {
          label: 'Admin',
          value: 'admin',
        },
        {
          label: 'User',
          value: 'user',
        },
      ],
      defaultValue: ['user'],
      required: true,
    },
    {
      name: 'membership',
      type: 'group',
      label: 'Membership',
      // Only an admin (or the server itself, via the /api/membership endpoints) may
      // change these — otherwise anyone could PATCH themselves into a paid member.
      access: {
        create: isAdmin,
        update: isAdmin,
      },
      admin: {
        description:
          'Paid membership. PayPal subscribers are kept in sync automatically. To give someone a free membership: status Active, plan Complimentary, provider Manual, and leave "Paid through" empty (or set a date for a time-limited one).',
      },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'status',
              type: 'select',
              defaultValue: 'none',
              index: true,
              options: [
                { label: 'None', value: 'none' },
                { label: 'Active', value: 'active' },
                { label: 'Cancelled (access until paid-through date)', value: 'cancelled' },
                { label: 'Payment failed', value: 'past_due' },
                { label: 'Expired', value: 'expired' },
              ],
            },
            {
              name: 'plan',
              type: 'select',
              options: [
                { label: 'Monthly', value: 'monthly' },
                { label: 'Yearly', value: 'yearly' },
                { label: 'Complimentary', value: 'complimentary' },
              ],
            },
            {
              name: 'provider',
              type: 'select',
              options: [
                { label: 'PayPal', value: 'paypal' },
                { label: 'Manual', value: 'manual' },
              ],
            },
          ],
        },
        {
          type: 'row',
          fields: [
            {
              name: 'startedAt',
              type: 'date',
              label: 'Member since',
            },
            {
              name: 'currentPeriodEnd',
              type: 'date',
              label: 'Paid through',
              admin: { date: { pickerAppearance: 'dayAndTime' } },
            },
          ],
        },
        {
          type: 'row',
          fields: [
            {
              name: 'price',
              type: 'number',
              label: 'Price they pay',
              admin: {
                readOnly: true,
                description: 'Per month or per year, as on their PayPal plan',
              },
            },
            {
              name: 'foundingMember',
              type: 'checkbox',
              label: 'Founding member',
              admin: { readOnly: true },
            },
          ],
        },
        {
          name: 'paypalSubscriptionId',
          type: 'text',
          index: true,
          admin: { readOnly: true },
        },
        {
          name: 'lastSyncedAt',
          type: 'date',
          admin: {
            readOnly: true,
            date: { pickerAppearance: 'dayAndTime' },
            description: 'Last time the subscription was checked with PayPal',
          },
        },
        {
          name: 'emailNotes',
          type: 'checkbox',
          defaultValue: true,
          label: 'Receives the weekly note by email',
        },
        {
          type: 'collapsible',
          label: 'Contract record (consent, withdrawal, refund)',
          admin: { initCollapsed: true },
          fields: [
            {
              type: 'row',
              fields: [
                {
                  name: 'subscriptionStartedAt',
                  type: 'date',
                  label: 'Current subscription started',
                  admin: {
                    readOnly: true,
                    date: { pickerAppearance: 'dayAndTime' },
                    description: 'The 14-day withdrawal period runs from here',
                  },
                },
                {
                  name: 'termsAcceptedAt',
                  type: 'date',
                  label: 'Terms accepted',
                  admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
                },
                {
                  name: 'termsVersion',
                  type: 'text',
                  label: 'Terms version accepted',
                  admin: { readOnly: true },
                },
              ],
            },
            {
              type: 'row',
              fields: [
                {
                  name: 'withdrawnAt',
                  type: 'date',
                  label: 'Withdrew from the contract',
                  admin: {
                    readOnly: true,
                    date: { pickerAppearance: 'dayAndTime' },
                    description:
                      'Set when the member uses "Withdraw from contract". You must refund everything they paid within 14 days of this date.',
                  },
                },
                {
                  name: 'refundedAt',
                  type: 'date',
                  label: 'Refund sent',
                  admin: {
                    description:
                      'Fill in after you refunded a withdrawal in PayPal — your own record. A refund or chargeback made any other way is filled in by the site, which also ends the membership.',
                  },
                },
                {
                  name: 'renewalReminderFor',
                  type: 'date',
                  label: 'Renewal reminder sent for',
                  admin: {
                    readOnly: true,
                    description: 'Yearly plans get a reminder email before they renew',
                  },
                },
              ],
            },
          ],
        },
      ],
    },
    {
      name: 'preferences',
      type: 'group',
      fields: [
        {
          name: 'defaultTimeframe',
          label: 'Default Stats Timeframe',
          type: 'select',
          options: [
            { label: 'All Time', value: 'all' },
            { label: 'This Year', value: 'year' },
            { label: 'This Month', value: 'month' },
            { label: 'This Week', value: 'week' },
            { label: 'Last 30 Days', value: 'last30' },
          ],
          defaultValue: 'month',
        },
        {
          name: 'defaultChartView',
          label: 'Default Chart View',
          type: 'select',
          options: [
            { label: 'Grid', value: 'grid' },
            { label: 'List', value: 'list' },
            { label: 'Timeline', value: 'timeline' },
          ],
          defaultValue: 'grid',
        },
        {
          name: 'targetPositionSize',
          label: 'Target Position Size ($)',
          type: 'number',
          defaultValue: 25000,
          admin: {
            description: 'Your standard position size in dollars (100% allocation)',
            step: 1000,
          },
        }
      ],
    },
  ],
  timestamps: true,
}
