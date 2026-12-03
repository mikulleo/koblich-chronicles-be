import type { CollectionConfig } from 'payload'

import { isAdmin } from '../access/adminOnly'
import { PRICE_RANGE_OPTIONS, SURVEY_SOURCE_OPTIONS, WOULD_USE_OPTIONS } from '../membership/sessionSurvey'

/**
 * Answers to the 1-on-1 survey: would you use a session, and what would an hour be
 * worth to you. Anyone can answer, signed in or not — one answer per account, or per
 * browser for visitors without one (answering again replaces it). Written only through
 * /api/membership/session-interest, and open whether or not the membership is switched on.
 *
 * It exists to gather evidence before 1-on-1 sessions are offered at a price.
 */
export const SessionInterest: CollectionConfig = {
  slug: 'session-interest',
  labels: { singular: '1-on-1 Survey Answer', plural: '1-on-1 Survey Answers' },
  admin: {
    group: 'Membership',
    useAsTitle: 'wouldUse',
    defaultColumns: ['wouldUse', 'priceRange', 'user', 'isMember', 'source', 'updatedAt'],
    description:
      'Who would use a 1-on-1 and what they would pay for an hour. Anyone can answer — on the Trades page or the 1-on-1 page — without signing in; answers without a user came from visitors without an account. A summary of all answers is shown to you on the 1-on-1 page of the site.',
  },
  access: {
    // Visitors go through /api/membership/session-interest (local API with overrideAccess)
    create: isAdmin,
    read: isAdmin,
    update: isAdmin,
    delete: isAdmin,
  },
  defaultSort: '-updatedAt',
  fields: [
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      unique: true,
      index: true,
      admin: { readOnly: true, description: 'Empty when answered without signing in.' },
    },
    {
      name: 'visitor',
      type: 'text',
      unique: true,
      index: true,
      admin: {
        readOnly: true,
        hidden: true,
        description: 'Random ID kept in the browser, so a visitor without an account answers once.',
      },
    },
    {
      name: 'wouldUse',
      type: 'select',
      required: true,
      label: 'Would use a 1-on-1',
      options: [...WOULD_USE_OPTIONS],
    },
    {
      name: 'priceRange',
      type: 'select',
      label: 'Would pay for 60 minutes',
      options: [...PRICE_RANGE_OPTIONS],
      admin: { description: 'Empty when the answer above is No.' },
    },
    {
      name: 'isMember',
      type: 'checkbox',
      defaultValue: false,
      label: 'Paying member',
      admin: { readOnly: true, description: 'Had an active membership when answering.' },
    },
    {
      name: 'source',
      type: 'select',
      label: 'Answered on',
      options: [...SURVEY_SOURCE_OPTIONS],
      admin: { readOnly: true },
    },
  ],
  timestamps: true,
}
