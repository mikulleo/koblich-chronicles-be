import type { Payload } from 'payload'

import { createHash } from 'node:crypto'

import { getSiteURL } from '../emails'
import { formatDateTime } from '../legal'
import { richTextToHTML } from '../richText'
import { loadImages, mediaIn, type PdfImage } from './images'
import { cachedPdf, type PdfAsset, renderPdf } from './render'
import { designFingerprint, figure, noteDocument, qaDocument } from './template'

/**
 * The member PDFs: one weekly note, or the answered Q&A as a member sees it.
 *
 * Nothing is generated ahead of time — a PDF is built the first time somebody asks
 * for it and then kept until its content changes.
 */

export { populateUploads } from './images'

export type MemberPdf = { pdf: Buffer; filename: string }

/** "December 1, 2026", the way the site writes dates — as the day is in Prague */
const longDate = (value: unknown): string => {
  const date = new Date(String(value ?? ''))
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'Europe/Prague',
  }).format(date)
}

/** YYYY-MM-DD in Prague, for file names */
const dayStamp = (value: unknown): string => {
  const date = new Date(String(value ?? ''))
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Prague',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(Number.isNaN(date.getTime()) ? new Date() : date)
}

const keyOf = (...parts: unknown[]): string =>
  createHash('sha256')
    .update(JSON.stringify([designFingerprint(), getSiteURL(), ...parts]))
    .digest('hex')
    .slice(0, 40)

/** Rich text → HTML whose images point at the prepared copies, plus those copies as page assets. */
const htmlWithImages = (data: unknown, images: Map<string, PdfImage>, assets: Map<string, PdfAsset>) =>
  richTextToHTML(data, (media) => {
    const id = String(media.id ?? '')
    const image = images.get(id)
    if (!image) return ''
    const src = `/img/${encodeURIComponent(id)}`
    assets.set(src, image)
    return figure(src, image, media.alt)
  })

// ------------------------------------------------------------------ weekly note

export type NotePdfSource = {
  id?: number | string | null
  title?: string | null
  teaser?: string | null
  /** Lexical rich text with its images filled in (a saved note read at depth 1, or `populateUploads`) */
  content?: unknown
  publishedAt?: string | null
}

/**
 * A draft looks exactly like the published note will — that is what makes it a preview.
 * Until it has a publication date it carries the current one.
 */
export const weeklyNotePdf = async (payload: Payload, source: NotePdfSource): Promise<MemberPdf> => {
  const published = new Date(String(source.publishedAt ?? ''))
  const dated = !Number.isNaN(published.getTime())
  const when = dated ? published.toISOString() : new Date().toISOString()
  const title = String(source.title ?? '').trim() || 'Weekly note'
  const teaser = String(source.teaser ?? '').trim()

  // Without a publication date the PDF shows the current time, so it is rebuilt each minute
  const key = keyOf('note', source.id ?? null, title, teaser, source.content ?? null, dated ? when : when.slice(0, 16))

  const pdf = await cachedPdf(`note-${key}`, async () => {
    const images = await loadImages(payload, mediaIn(source.content))
    const assets = new Map<string, PdfAsset>()
    const html = noteDocument({
      title,
      teaser,
      contentHtml: htmlWithImages(source.content, images, assets),
      date: longDate(when),
      dateTime: formatDateTime(when),
      url: source.id ? `${getSiteURL()}/membership/weekly/${source.id}` : null,
    })
    return renderPdf(html, assets)
  })

  return { pdf, filename: `koblich-chronicles-weekly-note-${dayStamp(when)}.pdf` }
}

// -------------------------------------------------------------------------- Q&A

export type QaPdfSource = {
  id: number | string
  question: string
  /** Lexical rich text with its images filled in */
  answer?: unknown
  createdAt: string
  answeredAt?: string | null
  /** Asked by the member the PDF is for */
  mine: boolean
  keepPrivate?: boolean | null
}

/** The answers in the order given. Members who see the same answers share one cached file. */
export const qaPdf = async (payload: Payload, entries: QaPdfSource[]): Promise<MemberPdf> => {
  const now = new Date()
  const today = longDate(now)
  const normalized = entries.map((entry) => ({
    id: entry.id,
    question: entry.question,
    answer: entry.answer ?? null,
    createdAt: entry.createdAt,
    answeredAt: entry.answeredAt ?? entry.createdAt,
    mine: entry.mine,
    keepPrivate: entry.mine && Boolean(entry.keepPrivate),
  }))

  const pdf = await cachedPdf(`qa-${keyOf('qa', normalized, today)}`, async () => {
    const images = await loadImages(
      payload,
      normalized.flatMap((entry) => mediaIn(entry.answer)),
    )
    const assets = new Map<string, PdfAsset>()
    const html = qaDocument(
      normalized.map((entry) => ({
        id: entry.id,
        question: entry.question,
        answerHtml: htmlWithImages(entry.answer, images, assets),
        askedOn: longDate(entry.createdAt),
        answeredOn: longDate(entry.answeredAt),
        mine: entry.mine,
        keepPrivate: entry.keepPrivate,
      })),
      today,
    )
    return renderPdf(html, assets)
  })

  return { pdf, filename: `koblich-chronicles-qa-${dayStamp(now)}.pdf` }
}
