import type { GlobalConfig } from 'payload'

import { isAdmin } from '../access/adminOnly'

/**
 * Everything about the paid membership that should be changeable without a deploy:
 * the on/off switch, prices (regular and founding-member), the PayPal plan IDs, how long
 * a Q&A answer may take and the 1-on-1 price.
 *
 * Public read — the frontend needs prices and plan IDs to render the PayPal button,
 * and none of it is secret.
 */
export const MembershipConfig: GlobalConfig = {
  slug: 'membership-config',
  label: 'Membership Settings',
  admin: {
    group: 'Membership',
  },
  access: {
    read: () => true,
    update: isAdmin,
  },
  fields: [
    {
      name: 'enabled',
      type: 'checkbox',
      defaultValue: false,
      label: 'Membership is live',
      admin: {
        description:
          'Off = the Membership section and all its announcements stay hidden from visitors (admins still see it, to preview). Turn on when you are ready to launch.',
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'currency',
          type: 'select',
          required: true,
          defaultValue: 'USD',
          options: [
            { label: 'USD', value: 'USD' },
            { label: 'EUR', value: 'EUR' },
            { label: 'CZK', value: 'CZK' },
          ],
        },
        {
          name: 'monthlyPrice',
          type: 'number',
          required: true,
          min: 1,
          defaultValue: 15,
          label: 'Regular price per month',
        },
        {
          name: 'yearlyPrice',
          type: 'number',
          required: true,
          min: 1,
          defaultValue: 150,
          label: 'Regular price per year',
        },
      ],
    },
    {
      name: 'founding',
      type: 'group',
      label: 'Founding-member price',
      admin: {
        description:
          'A lower price for the first members. Whoever subscribes while it is on keeps it for as long as that subscription runs. Turn it off when the founding period is over: from then on new members pay the regular price above, and founding members are not affected. Shown only once its PayPal plans exist (`pnpm paypal:create-plans`).',
      },
      fields: [
        {
          name: 'active',
          type: 'checkbox',
          defaultValue: true,
          label: 'New members get the founding price',
        },
        {
          type: 'row',
          fields: [
            {
              name: 'monthlyPrice',
              type: 'number',
              min: 1,
              defaultValue: 12,
              label: 'Founding price per month',
            },
            {
              name: 'yearlyPrice',
              type: 'number',
              min: 1,
              defaultValue: 120,
              label: 'Founding price per year',
            },
          ],
        },
      ],
    },
    {
      name: 'paypal',
      type: 'group',
      label: 'PayPal subscription plans',
      admin: {
        description:
          'Plan IDs (P-…) of the PayPal billing plans. Created by `pnpm paypal:create-plans`, which reads the prices above. The price a member is charged is the one stored in the PayPal plan — after changing a price here, run the script again to get new plans (existing members stay on their old price).',
      },
      fields: [
        {
          type: 'row',
          fields: [
            { name: 'monthlyPlanId', type: 'text', label: 'Regular monthly plan' },
            { name: 'yearlyPlanId', type: 'text', label: 'Regular yearly plan' },
          ],
        },
        {
          type: 'row',
          fields: [
            { name: 'foundingMonthlyPlanId', type: 'text', label: 'Founding monthly plan' },
            { name: 'foundingYearlyPlanId', type: 'text', label: 'Founding yearly plan' },
          ],
        },
      ],
    },
    {
      name: 'notSoldIn',
      type: 'text',
      defaultValue: 'GB',
      label: 'Countries the membership is not sold in',
      admin: {
        description:
          'ISO country codes, separated by commas (e.g. "GB"). People who chose one of these countries at sign-up cannot subscribe. Default GB: the United Kingdom makes a foreign seller of digital subscriptions register for UK VAT from the very first sale, with no small-seller threshold. Clear the field once you are registered there, or if you decide otherwise.',
      },
    },
    {
      name: 'maxOpenQuestions',
      type: 'number',
      required: true,
      min: 1,
      defaultValue: 3,
      admin: {
        description: 'How many unanswered questions one member can have waiting at a time',
      },
    },
    {
      name: 'qa',
      type: 'group',
      label: 'Q&A',
      admin: {
        description:
          'There is no fixed Q&A day: you answer as questions come in. The site says questions are usually answered within a week, and at the latest within the number of days below.',
      },
      fields: [
        {
          name: 'answerWithinDays',
          type: 'number',
          required: true,
          min: 1,
          defaultValue: 14,
          label: 'Latest answer, in days',
          admin: {
            description:
              '14 = "two weeks at the latest". The email about a new question tells you the date this gives for it.',
          },
        },
      ],
    },
    {
      name: 'oneOnOne',
      type: 'group',
      label: '1-on-1 sessions',
      fields: [
        {
          name: 'mode',
          type: 'select',
          required: true,
          defaultValue: 'survey',
          label: 'What the 1-on-1 page offers',
          options: [
            { label: 'Survey — ask who would use a 1-on-1 and what they would pay', value: 'survey' },
            { label: 'Requests — members can request a session at the price below', value: 'requests' },
            { label: 'Nothing — 1-on-1 is not mentioned', value: 'off' },
          ],
          admin: {
            description:
              'Start with the survey: no price is shown anywhere and nobody can request a session. The answers are under Membership → 1-on-1 Survey Answers, with a summary on the 1-on-1 page of the site (only you see it). Switch to Requests once you know what to charge.',
          },
        },
        {
          name: 'defaultPrice',
          type: 'number',
          min: 0,
          defaultValue: 250,
          label: 'Price of one session',
          admin: {
            description:
              'Only used in Requests mode: announced on the site before anyone asks, and copied into each new request. You can still change it on a single request before approving (0 = no charge).',
          },
        },
        {
          name: 'durationMinutes',
          type: 'number',
          min: 10,
          defaultValue: 60,
          label: 'Length of one session (minutes)',
        },
      ],
    },
  ],
}
