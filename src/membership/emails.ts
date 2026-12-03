import type { Payload } from 'payload'

/**
 * Emails sent to members: the weekly note, "your question was answered",
 * and 1-on-1 request updates. Same look as the welcome / reset emails.
 */

/** Public website (the frontend) — where every link in a member email points. */
export const getSiteURL = (): string =>
  (process.env.SITE_URL || 'https://www.koblich-chronicles.com').replace(/\/$/, '')

export const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/** Plain text a person typed → safe HTML that keeps their line breaks. */
export const textToHtml = (value: unknown): string => escapeHtml(value).replace(/\r?\n/g, '<br />')

type MemberEmailArgs = {
  heading: string
  /** Already-safe HTML */
  bodyHtml: string
  cta?: { label: string; path: string }
  footer?: string
}

export const renderMemberEmail = ({ heading, bodyHtml, cta, footer }: MemberEmailArgs): string => {
  const ctaHtml = cta
    ? `
      <div style="text-align: center; margin: 32px 0;">
        <a href="${escapeHtml(`${getSiteURL()}${cta.path}`)}" style="display: inline-block; background-color: #082d7d; color: #ffffff; font-weight: 600; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-size: 15px;">
          ${escapeHtml(cta.label)}
        </a>
      </div>`
    : ''

  return `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 32px 24px; color: #1a1a2e;">
      <div style="text-align: center; margin-bottom: 32px;">
        <h1 style="font-size: 28px; font-weight: 700; color: #082d7d; margin: 0;">Koblich Chronicles</h1>
        <p style="color: #64748b; font-size: 14px; margin-top: 4px;">Membership</p>
      </div>

      <h2 style="font-size: 20px; font-weight: 600; margin-bottom: 16px;">${escapeHtml(heading)}</h2>

      <div style="font-size: 15px; line-height: 1.7; color: #334155;">${bodyHtml}</div>
      ${ctaHtml}
      <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
      <p style="font-size: 12px; color: #94a3b8; text-align: center; line-height: 1.6;">
        ${footer ?? 'You received this because you are a member of koblich-chronicles.com.'}<br />
        General education and personal opinion only &mdash; not investment advice and not a
        recommendation to buy or sell anything. The author trades his own account and may hold
        positions in the markets discussed.<br />
        Koblich Chronicles &middot; Leoš Mikulka, IČO 23078928, Krajinova 1006/88, 674 01 Třebíč, Czech Republic
      </p>
    </div>
  `
}

/** Never throws — a failed email must not fail the save that triggered it. */
export const sendMemberEmail = async (
  payload: Payload,
  args: MemberEmailArgs & { to: string; subject: string },
): Promise<boolean> => {
  try {
    await payload.sendEmail({
      to: args.to,
      subject: args.subject,
      html: renderMemberEmail(args),
    })
    return true
  } catch (error) {
    payload.logger.error({ err: error }, `[membership] failed to send "${args.subject}" to ${args.to}`)
    return false
  }
}
