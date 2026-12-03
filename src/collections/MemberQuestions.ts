import type { CollectionAfterChangeHook, CollectionConfig } from 'payload'

import { isAdmin } from '../access/adminOnly'
import { sendMemberEmail, textToHtml } from '../membership/emails'
import { isEmptyRichText, memberContentEditor } from '../membership/richText'

/**
 * Written Q&A for members.
 *
 * Members ask through /api/membership/questions (never the generic REST API).
 * Answers are written only — no video. The answer editor takes images, so a
 * screenshot can go into an answer when Leoš feels like adding one.
 *
 * Answered questions are shown to all members without the asker's name, unless
 * the asker asked to keep it private.
 */

const emailAskerWhenAnswered: CollectionAfterChangeHook = ({ doc, previousDoc, req }) => {
  if (doc.status !== 'answered' || previousDoc?.status === 'answered') return doc

  void (async () => {
    try {
      const userId = typeof doc.user === 'object' ? doc.user?.id : doc.user
      if (!userId) return
      const user = await req.payload.findByID({
        collection: 'users',
        id: userId,
        depth: 0,
        overrideAccess: true,
      })
      await sendMemberEmail(req.payload, {
        to: user.email,
        subject: 'Your question has been answered — Koblich Chronicles',
        heading: 'Your question has been answered',
        bodyHtml: `
          <p>You asked:</p>
          <blockquote style="margin: 0 0 16px; padding: 8px 16px; border-left: 3px solid #cbd5e1; color: #475569;">${textToHtml(doc.question)}</blockquote>
          <p>The answer is waiting for you in the members' Q&amp;A.</p>
        `,
        cta: { label: 'Read the answer', path: '/membership/qa' },
      })
    } catch (error) {
      req.payload.logger.error({ err: error }, `[membership] answer email failed for question ${doc.id}`)
    }
  })()

  return doc
}

export const MemberQuestions: CollectionConfig = {
  slug: 'member-questions',
  labels: { singular: 'Member Question', plural: 'Member Questions (Q&A)' },
  admin: {
    group: 'Membership',
    useAsTitle: 'excerpt',
    defaultColumns: ['excerpt', 'user', 'status', 'createdAt'],
    description:
      'Questions from members. Write the answer (you can drop a screenshot into it), set status to Answered — the member gets an email.',
  },
  access: {
    // Members go through /api/membership/questions (local API with overrideAccess)
    create: isAdmin,
    read: isAdmin,
    update: isAdmin,
    delete: isAdmin,
  },
  defaultSort: '-createdAt',
  hooks: {
    beforeChange: [
      ({ data, originalDoc }) => {
        const question = String(data.question ?? originalDoc?.question ?? '')
        data.excerpt = question.replace(/\s+/g, ' ').trim().slice(0, 90)

        const answer = data.answer === undefined ? originalDoc?.answer : data.answer
        if (data.status === 'answered' && isEmptyRichText(answer)) {
          throw new Error('Write an answer before marking the question as answered.')
        }
        if (data.status === 'answered' && !data.answeredAt && !originalDoc?.answeredAt) {
          data.answeredAt = new Date().toISOString()
        }
        return data
      },
    ],
    afterChange: [emailAskerWhenAnswered],
  },
  fields: [
    {
      name: 'excerpt',
      type: 'text',
      admin: { hidden: true },
    },
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
      admin: { position: 'sidebar', readOnly: true },
    },
    {
      name: 'question',
      type: 'textarea',
      required: true,
      maxLength: 2000,
    },
    {
      name: 'keepPrivate',
      type: 'checkbox',
      defaultValue: false,
      label: 'Keep private',
      admin: {
        position: 'sidebar',
        description: 'Ticked by the member: do not show this Q&A to other members.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'open',
      index: true,
      options: [
        { label: 'Open', value: 'open' },
        { label: 'Answered', value: 'answered' },
        { label: 'Declined', value: 'declined' },
      ],
      admin: {
        position: 'sidebar',
        description:
          'Declined = you will not answer this one. ALWAYS decline (never answer, not even privately) a question that asks what to buy, sell or hold, or about the member\'s own positions or portfolio: an individual answer to that is licensed investment advice, and a disclaimer does not change it. Answer about method, process, risk and psychology, with past or closed examples.',
      },
    },
    {
      name: 'answer',
      type: 'richText',
      editor: memberContentEditor,
      admin: { description: 'Written answer. Screenshots and other images can be added from the toolbar.' },
    },
    {
      name: 'answeredAt',
      type: 'date',
      admin: { position: 'sidebar', readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
  ],
  timestamps: true,
}
