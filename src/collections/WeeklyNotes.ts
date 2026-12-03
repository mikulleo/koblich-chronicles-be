import type { CollectionAfterChangeHook, CollectionConfig, Payload } from 'payload'

import { isAdmin } from '../access/adminOnly'
import { getAdminNotificationRecipient } from '../utilities/adminNotifications'
import { escapeHtml, getSiteURL, sendMemberEmail, textToHtml } from '../membership/emails'
import { memberContentEditor, richTextToHTML } from '../membership/richText'
import { findActiveMembers } from '../membership/state'

/**
 * Leoš's weekly market note — the paid newsletter.
 *
 * Title, date and teaser are public (they are the shop window); the content is
 * members-only. Nothing here is readable through the generic REST API — the
 * /api/membership/notes endpoints decide who sees what.
 *
 * Publishing with "Email members" ticked sends the note once to every active
 * member who has emails turned on (plus a copy to the admin address).
 *
 * Members can also download a note as a PDF (src/membership/pdf); the "Preview PDF"
 * button in the sidebar shows that PDF before the note is published.
 */

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const emailNoteToMembers = async (payload: Payload, noteId: number | string): Promise<void> => {
  // The save that triggered this may not be committed yet — retry briefly.
  let note = null
  for (let attempt = 0; attempt < 5 && !note; attempt++) {
    await wait(1500)
    note = await payload
      .findByID({ collection: 'weekly-notes', id: noteId, depth: 1, overrideAccess: true })
      .catch(() => null)
    if (note && note.status !== 'published') note = null
  }
  if (!note || note.emailSentAt || !note.emailMembers) return

  // Claim the send first so a second save can never trigger a duplicate mailing.
  await payload.update({
    collection: 'weekly-notes',
    id: noteId,
    data: { emailSentAt: new Date().toISOString() },
    overrideAccess: true,
    context: { skipNoteEmail: true },
  })

  const contentHtml = richTextToHTML(note.content)
  const members = await findActiveMembers(payload)
  const recipients = new Set<string>(
    members.filter((member) => member.membership?.emailNotes !== false).map((member) => member.email),
  )
  recipients.add(getAdminNotificationRecipient())

  let sent = 0
  for (const to of recipients) {
    const ok = await sendMemberEmail(payload, {
      to,
      subject: `${note.title} — Koblich Chronicles weekly note`,
      heading: note.title,
      bodyHtml: `
        ${note.teaser ? `<p style="color: #64748b;"><em>${textToHtml(note.teaser)}</em></p>` : ''}
        ${contentHtml}
      `,
      cta: { label: 'Read on the site', path: `/membership/weekly/${note.id}` },
      footer: `You received this because you are a member of koblich-chronicles.com. You can turn these emails off on the <a href="${escapeHtml(`${getSiteURL()}/membership`)}" style="color: #94a3b8;">Membership page</a>.`,
    })
    if (ok) sent++
    await wait(400) // be gentle with the SMTP account
  }

  await payload.update({
    collection: 'weekly-notes',
    id: noteId,
    data: { emailRecipients: sent },
    overrideAccess: true,
    context: { skipNoteEmail: true },
  })
  payload.logger.info(`[membership] weekly note ${noteId} emailed to ${sent}/${recipients.size}`)
}

const emailOnPublish: CollectionAfterChangeHook = ({ doc, req, context }) => {
  if (context?.skipNoteEmail) return doc
  if (doc.status !== 'published' || !doc.emailMembers || doc.emailSentAt) return doc

  // Fire-and-forget: the admin's save must not wait for dozens of SMTP round-trips.
  void emailNoteToMembers(req.payload, doc.id).catch((error) => {
    req.payload.logger.error({ err: error }, `[membership] emailing weekly note ${doc.id} failed`)
  })
  return doc
}

export const WeeklyNotes: CollectionConfig = {
  slug: 'weekly-notes',
  labels: { singular: 'Weekly Note', plural: 'Weekly Notes' },
  admin: {
    group: 'Membership',
    useAsTitle: 'title',
    defaultColumns: ['title', 'status', 'publishedAt', 'emailSentAt', 'emailRecipients'],
    description:
      'Your weekly view on the markets for paying members. Title and teaser are public; the content is members-only.',
  },
  access: {
    create: isAdmin,
    read: isAdmin,
    update: isAdmin,
    delete: isAdmin,
  },
  defaultSort: '-publishedAt',
  hooks: {
    beforeChange: [
      ({ data }) => {
        if (data.status === 'published' && !data.publishedAt) {
          data.publishedAt = new Date().toISOString()
        }
        return data
      },
    ],
    afterChange: [emailOnPublish],
  },
  fields: [
    {
      name: 'title',
      type: 'text',
      required: true,
    },
    {
      name: 'teaser',
      type: 'textarea',
      required: true,
      maxLength: 400,
      admin: {
        description:
          'One or two sentences everybody can see (also non-members) — what this week is about, without giving the view away.',
      },
    },
    {
      name: 'content',
      type: 'richText',
      editor: memberContentEditor,
      admin: {
        description:
          'Members only. Market view, groups, what you are watching — no single-ticker calls. If you ever do name a stock or ETF together with a view on it, the rules for "investment recommendations" apply: put in the note itself (not behind a link) your name, the date and time, what is fact and what is opinion, and whether you hold a position in it.',
      },
    },
    {
      name: 'status',
      type: 'select',
      required: true,
      defaultValue: 'draft',
      options: [
        { label: 'Draft', value: 'draft' },
        { label: 'Published', value: 'published' },
      ],
      admin: { position: 'sidebar' },
    },
    {
      // "Preview PDF": the PDF members can download, built from the editor as it stands
      name: 'pdfPreview',
      type: 'ui',
      admin: {
        position: 'sidebar',
        components: { Field: '@/components/NotePdfPreview#NotePdfPreview' },
      },
    },
    {
      name: 'publishedAt',
      type: 'date',
      index: true,
      admin: {
        position: 'sidebar',
        date: { pickerAppearance: 'dayAndTime' },
        description: 'Filled in automatically when you publish',
      },
    },
    {
      name: 'emailMembers',
      type: 'checkbox',
      defaultValue: true,
      label: 'Email members when published',
      admin: {
        position: 'sidebar',
        description: 'Sent once, at the moment the note is first saved as Published.',
      },
    },
    {
      name: 'emailSentAt',
      type: 'date',
      admin: { position: 'sidebar', readOnly: true, date: { pickerAppearance: 'dayAndTime' } },
    },
    {
      name: 'emailRecipients',
      type: 'number',
      admin: { position: 'sidebar', readOnly: true, description: 'Emails delivered to the mail server' },
    },
  ],
  timestamps: true,
}
