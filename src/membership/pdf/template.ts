import fs from 'node:fs'
import path from 'node:path'

import { escapeHtml, getSiteURL } from '../emails'
import { SELLER } from '../legal'

/**
 * The look of the member PDFs — the website's "paper and ink" on A4:
 * Manrope headings, Inter text, the site's ink / brand blue, a night-blue cover.
 *
 * Layout: headings and screenshots use the full width of the page, running text sits
 * in a narrower column (a comfortable line length), indented from the left.
 */

/** Bump when the HTML structure changes, so cached PDFs are rebuilt (CSS changes are picked up by themselves). */
export const LAYOUT_VERSION = 1

// A4 with the margins of @page below
const CONTENT_WIDTH_MM = 178
const CONTENT_HEIGHT_MM = 253
const TEXT_INDENT_MM = 26
/** A screenshot is never stretched below this resolution, so small ones stay sharp */
const MIN_IMAGE_DPI = 150
const MAX_IMAGE_HEIGHT_MM = CONTENT_HEIGHT_MM - 22

const INK = '#0b1324'
const BRAND = '#0b3fb3'
const MUTED = '#566074'
const LINE = '#e2e6ee'

const LATIN =
  'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD'
const LATIN_EXT =
  'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF'

const FONT_FILES: { family: string; style: string; weight: string; file: string; range: string }[] = [
  { family: 'Manrope', style: 'normal', weight: '200 800', file: 'manrope-latin-wght-normal.woff2', range: LATIN },
  { family: 'Manrope', style: 'normal', weight: '200 800', file: 'manrope-latin-ext-wght-normal.woff2', range: LATIN_EXT },
  { family: 'Inter', style: 'normal', weight: '100 900', file: 'inter-latin-wght-normal.woff2', range: LATIN },
  { family: 'Inter', style: 'normal', weight: '100 900', file: 'inter-latin-ext-wght-normal.woff2', range: LATIN_EXT },
  { family: 'Inter', style: 'italic', weight: '100 900', file: 'inter-latin-wght-italic.woff2', range: LATIN },
  { family: 'Inter', style: 'italic', weight: '100 900', file: 'inter-latin-ext-wght-italic.woff2', range: LATIN_EXT },
]

/** The fonts travel inside the document, so the server needs none installed. */
const fontFaces = (): string => {
  const dir = path.join(process.cwd(), 'src', 'membership', 'pdf', 'fonts')
  return FONT_FILES.map(({ family, style, weight, file, range }) => {
    let data: string
    try {
      data = fs.readFileSync(path.join(dir, file)).toString('base64')
    } catch {
      return '' // falls back to the system sans-serif
    }
    return `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};font-display:block;src:url(data:font/woff2;base64,${data}) format('woff2');unicode-range:${range};}`
  }).join('\n')
}

const cssString = (value: string): string =>
  `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ')}"`

const HEADING_FONT = `'Manrope', 'Inter', -apple-system, 'Helvetica Neue', Arial, sans-serif`
const TEXT_FONT = `'Inter', -apple-system, 'Helvetica Neue', Arial, sans-serif`

const styles = (running: string): string => `
@page {
  size: A4;
  margin: 22mm 16mm 22mm;
  @top-left { content: "Koblich Chronicles"; font: 800 7.6pt ${HEADING_FONT}; letter-spacing: -0.01em; color: ${INK}; }
  @top-right { content: ${cssString(running)}; font: 500 7.4pt ${TEXT_FONT}; color: ${MUTED}; }
  @bottom-left { content: "General education and personal opinion. Not investment advice."; font: 400 6.8pt ${TEXT_FONT}; color: #8a93a6; }
  @bottom-right { content: counter(page) " / " counter(pages); font: 700 7.6pt ${HEADING_FONT}; color: ${MUTED}; }
}
@page cover {
  margin: 0;
  @top-left { content: none; }
  @top-right { content: none; }
  @bottom-left { content: none; }
  @bottom-right { content: none; }
}

* { box-sizing: border-box; }
html { font-family: ${TEXT_FONT}; font-size: 10.4pt; line-height: 1.64; color: ${INK}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; }
p, h1, h2, h3, h4, ul, ol, figure, blockquote { margin: 0; }
a { color: ${BRAND}; text-decoration: underline; text-decoration-thickness: 0.5pt; text-underline-offset: 2pt; }
strong, b { font-weight: 650; }

/* ---- cover ---- */
.cover {
  page: cover; break-after: page;
  position: relative; overflow: hidden;
  width: 210mm; height: 297mm; padding: 17mm 16mm 15mm;
  display: flex; flex-direction: column;
  color: #f4f7fc;
  background:
    radial-gradient(135mm 120mm at 92% 4%, rgba(62, 120, 255, 0.5), rgba(62, 120, 255, 0) 70%),
    radial-gradient(150mm 130mm at 0% 104%, rgba(11, 63, 179, 0.62), rgba(11, 63, 179, 0) 72%),
    linear-gradient(165deg, #0d1e3c 0%, #0a1629 46%, #060d1b 100%);
}
.cover-ring { position: absolute; right: -62mm; top: 34mm; width: 190mm; height: 190mm; }
.cover-top { position: relative; display: flex; justify-content: space-between; align-items: center; }
.cover-brand { font: 800 12pt ${HEADING_FONT}; letter-spacing: -0.02em; }
.cover-pill { font: 700 6.6pt ${HEADING_FONT}; letter-spacing: 0.16em; text-transform: uppercase; padding: 3.6pt 9pt; border: 0.6pt solid rgba(244, 247, 252, 0.34); border-radius: 99pt; color: rgba(244, 247, 252, 0.86); }
.cover-main { position: relative; margin-top: auto; padding-bottom: 15mm; }
.cover-kicker { font: 700 8pt ${HEADING_FONT}; letter-spacing: 0.18em; text-transform: uppercase; color: #8fb5ff; }
.cover-title { margin-top: 7mm; max-width: 172mm; font: 800 50pt/1.02 ${HEADING_FONT}; letter-spacing: -0.042em; word-spacing: 0.05em; text-wrap: balance; overflow-wrap: anywhere; }
.cover-title.is-medium { font-size: 40pt; line-height: 1.04; }
.cover-title.is-long { font-size: 30pt; line-height: 1.08; letter-spacing: -0.035em; }
.cover-lede { margin-top: 8mm; max-width: 146mm; font-size: 13pt; line-height: 1.5; color: rgba(244, 247, 252, 0.74); text-wrap: pretty; }
.cover-meta { position: relative; display: flex; gap: 14mm; padding-top: 6mm; border-top: 0.5pt solid rgba(244, 247, 252, 0.18); }
.cover-meta div { min-width: 0; }
.cover-meta dt { font: 700 6.2pt ${HEADING_FONT}; letter-spacing: 0.16em; text-transform: uppercase; color: rgba(244, 247, 252, 0.5); }
.cover-meta dd { margin: 2.4pt 0 0; font: 600 9.6pt ${HEADING_FONT}; letter-spacing: -0.005em; color: #f4f7fc; }
.cover-meta dl { margin: 0; }

/* ---- running text ---- */
.prose > * { margin-left: ${TEXT_INDENT_MM}mm; }
.prose > * + * { margin-top: 0.82em; }
.prose p { orphans: 3; widows: 3; }
.prose h2, .prose h3, .prose h4 { font-family: ${HEADING_FONT}; color: ${INK}; break-after: avoid; text-wrap: balance; }
/* The blue bar is the heading's own background, so a page break can never part them */
.prose h2 { margin-left: 0; margin-top: 30pt; padding-top: 11.5pt; font-size: 20pt; font-weight: 750; line-height: 1.14; letter-spacing: -0.03em; break-inside: avoid; background: linear-gradient(${BRAND}, ${BRAND}) no-repeat left top / 14mm 2.4pt; }
.prose h2 + * { margin-top: 10pt; }
.prose h3 { margin-top: 20pt; font-size: 13.4pt; font-weight: 700; line-height: 1.25; letter-spacing: -0.02em; }
.prose h4 { margin-top: 16pt; font-size: 10.8pt; font-weight: 750; line-height: 1.3; letter-spacing: -0.005em; }
.prose h3 + *, .prose h4 + * { margin-top: 5pt; }
.prose > :first-child { margin-top: 0; }
.prose ul, .prose ol { padding-left: 15pt; }
.prose ul ul, .prose ul ol, .prose ol ul, .prose ol ol { margin-top: 3pt; }
.prose li + li { margin-top: 3pt; }
.prose li::marker { color: ${BRAND}; font-weight: 700; }
.prose blockquote { padding: 1pt 0 1pt 13pt; border-left: 2.4pt solid ${BRAND}; font: 600 12.4pt/1.45 ${HEADING_FONT}; letter-spacing: -0.012em; color: ${INK}; break-inside: avoid; }
.prose hr { height: 0.6pt; border: 0; background: ${LINE}; margin-top: 18pt; margin-bottom: 18pt; }

/* ---- screenshots ---- */
.prose .shot { margin-left: 0; margin-top: 13pt; margin-bottom: 15pt; break-inside: avoid; }
.prose .shot.is-inset { margin-left: ${TEXT_INDENT_MM}mm; }
.prose .shot + .shot { margin-top: 0; }
.shot img { display: block; border-radius: 5pt; outline: 0.5pt solid rgba(11, 19, 36, 0.14); outline-offset: -0.5pt; }
.shot figcaption { margin-top: 5pt; font-size: 7.8pt; line-height: 1.4; color: ${MUTED}; }

/* ---- Q&A ---- */
.toc { margin-bottom: 14mm; }
.toc-title { font: 700 7.4pt ${HEADING_FONT}; letter-spacing: 0.16em; text-transform: uppercase; color: ${MUTED}; }
.toc ol { list-style: none; margin: 4mm 0 0; padding: 0; border-top: 0.6pt solid ${LINE}; }
.toc li { break-inside: avoid; border-bottom: 0.6pt solid ${LINE}; }
.toc a { display: flex; align-items: baseline; gap: 5mm; padding: 5.4pt 0; color: ${INK}; text-decoration: none; }
.toc-n { flex: none; width: ${TEXT_INDENT_MM - 5}mm; font: 800 8pt ${HEADING_FONT}; color: ${BRAND}; font-variant-numeric: tabular-nums; }
.toc-q { flex: 1; min-width: 0; font-size: 9.4pt; line-height: 1.4; }
.toc-d { flex: none; font-size: 7.6pt; color: ${MUTED}; }

.qa { padding-top: 9mm; }
.qa + .qa { margin-top: 10mm; border-top: 0.6pt solid ${LINE}; }
.qa-head { display: flex; break-inside: avoid; break-after: avoid; }
.qa-n { flex: none; width: ${TEXT_INDENT_MM}mm; font: 800 22pt/1 ${HEADING_FONT}; letter-spacing: -0.04em; color: #c5cfe2; font-variant-numeric: tabular-nums; }
.qa-head > div { flex: 1; min-width: 0; }
.qa-meta { font: 700 6.8pt ${HEADING_FONT}; letter-spacing: 0.14em; text-transform: uppercase; color: ${MUTED}; }
.qa-private { margin-left: 5pt; padding: 1.4pt 5pt; border: 0.5pt solid #c5cfe2; border-radius: 99pt; letter-spacing: 0.1em; }
.qa-q { margin-top: 4pt; font: 700 14pt/1.34 ${HEADING_FONT}; letter-spacing: -0.02em; white-space: pre-line; overflow-wrap: anywhere; text-wrap: pretty; }
.qa-q.is-long { font-size: 10.8pt; font-weight: 600; line-height: 1.5; letter-spacing: -0.005em; }
.qa-by { margin: 7mm 0 4pt ${TEXT_INDENT_MM}mm; font: 700 6.8pt ${HEADING_FONT}; letter-spacing: 0.14em; text-transform: uppercase; color: ${BRAND}; break-after: avoid; }
.qa .prose h2 { margin-left: ${TEXT_INDENT_MM}mm; margin-top: 18pt; padding-top: 0; background: none; font-size: 13.4pt; font-weight: 700; letter-spacing: -0.02em; }

/* ---- the small print at the end ---- */
.endnote { margin-top: 14mm; padding: 11pt 13pt; border-radius: 7pt; background: #f3f5f9; font-size: 7.6pt; line-height: 1.56; color: ${MUTED}; break-inside: avoid; }
.endnote strong { color: ${INK}; }
.endnote p + p { margin-top: 4pt; }
`

/** A ring cut off by the edge of the page — the shape of the site's logo */
const COVER_RING = `
<svg class="cover-ring" viewBox="0 0 200 200" aria-hidden="true">
  <defs>
    <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#8fb5ff" stop-opacity="0.55"/>
      <stop offset="0.55" stop-color="#3e78ff" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#8fb5ff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <circle cx="100" cy="100" r="72" fill="none" stroke="url(#ring)" stroke-width="34"/>
  <circle cx="100" cy="100" r="99" fill="none" stroke="#8fb5ff" stroke-opacity="0.16" stroke-width="0.3"/>
</svg>`

const siteHost = (): string => getSiteURL().replace(/^https?:\/\//, '')

export type CoverContent = {
  kicker: string
  title: string
  lede?: string | null
  meta: { label: string; value: string }[]
}

const cover = ({ kicker, title, lede, meta }: CoverContent): string => {
  const size = title.length > 80 ? ' is-long' : title.length > 38 ? ' is-medium' : ''
  return `
<section class="cover">
  ${COVER_RING}
  <div class="cover-top">
    <span class="cover-brand">Koblich Chronicles</span>
    <span class="cover-pill">For members</span>
  </div>
  <div class="cover-main">
    <p class="cover-kicker">${escapeHtml(kicker)}</p>
    <h1 class="cover-title${size}">${escapeHtml(title)}</h1>
    ${lede ? `<p class="cover-lede">${escapeHtml(lede)}</p>` : ''}
  </div>
  <dl class="cover-meta">
    ${meta.map(({ label, value }) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}
  </dl>
</section>`
}

const endnote = (lines: string[]): string => `
<aside class="endnote">
  ${lines.map((line) => `<p>${line}</p>`).join('')}
  <p>Everything in the membership is general education and the author&rsquo;s personal opinion. It is not investment advice, not a model portfolio, and not a recommendation to buy or sell any security; it does not take your personal situation into account. The author trades his own account and may hold positions in the markets and groups written about. Trading involves a real risk of losing money, and past results say nothing certain about future ones.</p>
  <p>Written for members of ${escapeHtml(siteHost())}. Please do not pass it on. &copy; ${escapeHtml(SELLER.name)}, business ID (I&#268;O) ${escapeHtml(SELLER.ico)}, ${escapeHtml(SELLER.address)}.</p>
</aside>`

const page = (title: string, running: string, body: string): string => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<meta name="author" content="${escapeHtml(SELLER.name)}">
<style>
${fontFaces()}
${styles(running)}
</style>
</head>
<body>
${body}
</body>
</html>`

/** Size on the page for a screenshot of the given pixel size, and whether it sits in the text column. */
export const figure = (
  src: string,
  image: { width: number; height: number },
  caption?: string | null,
): string => {
  const natural = (image.width / MIN_IMAGE_DPI) * 25.4
  const scale = Math.min(
    1,
    CONTENT_WIDTH_MM / natural,
    MAX_IMAGE_HEIGHT_MM / ((image.height / MIN_IMAGE_DPI) * 25.4),
  )
  const width = Math.round(natural * scale * 10) / 10
  const height = Math.round((width * image.height * 10) / image.width) / 10
  const inset = width <= CONTENT_WIDTH_MM - TEXT_INDENT_MM ? ' is-inset' : ''
  return `<figure class="shot${inset}"><img src="${escapeHtml(src)}" alt="${escapeHtml(caption ?? '')}" style="width:${width}mm;height:${height}mm">${
    caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''
  }</figure>`
}

// ------------------------------------------------------------------ weekly note

export type NoteDocument = {
  title: string
  teaser?: string | null
  /** Already-safe HTML of the note */
  contentHtml: string
  /** "December 1, 2026" */
  date: string
  /** "1 December 2026, 18:32 (Prague time)" */
  dateTime: string
  /** Link to the note on the site; none for a note that has not been saved yet */
  url?: string | null
}

export const noteDocument = (note: NoteDocument): string =>
  page(
    `${note.title} — Koblich Chronicles weekly note`,
    `Weekly note  ·  ${note.date}`,
    `${cover({
      kicker: 'Weekly note',
      title: note.title,
      lede: note.teaser,
      meta: [
        { label: 'Written by', value: SELLER.name },
        { label: 'Published', value: note.date },
        { label: 'Read online', value: siteHost() },
      ],
    })}
<main class="prose">
${note.contentHtml || '<p>This note has no content yet.</p>'}
</main>
${endnote([
  `<strong>${escapeHtml(note.title)}</strong> &middot; weekly note by ${escapeHtml(SELLER.name)}, published ${escapeHtml(note.dateTime)}.${
    note.url ? ` Online: <a href="${escapeHtml(note.url)}">${escapeHtml(note.url.replace(/^https?:\/\//, ''))}</a>` : ''
  }`,
])}`,
  )

// -------------------------------------------------------------------------- Q&A

export type QaDocumentEntry = {
  id: number | string
  question: string
  /** Already-safe HTML of the answer */
  answerHtml: string
  askedOn: string
  answeredOn: string
  mine: boolean
  keepPrivate: boolean
}

const excerpt = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

export const qaDocument = (entries: QaDocumentEntry[], today: string): string => {
  const number = (index: number) => String(index + 1).padStart(2, '0')
  const url = `${getSiteURL()}/membership/qa`

  const contents =
    entries.length > 3
      ? `
<nav class="toc">
  <p class="toc-title">In this document</p>
  <ol>
    ${entries
      .map(
        (entry, index) =>
          `<li><a href="#q-${escapeHtml(entry.id)}"><span class="toc-n">${number(index)}</span><span class="toc-q">${escapeHtml(excerpt(entry.question, 150))}</span><span class="toc-d">${escapeHtml(entry.answeredOn)}</span></a></li>`,
      )
      .join('\n    ')}
  </ol>
</nav>`
      : ''

  const answers = entries
    .map(
      (entry, index) => `
<article class="qa" id="q-${escapeHtml(entry.id)}">
  <header class="qa-head">
    <span class="qa-n">${number(index)}</span>
    <div>
      <p class="qa-meta">${entry.mine ? 'You asked' : 'A member asked'} &middot; ${escapeHtml(entry.askedOn)}${
        entry.mine && entry.keepPrivate ? '<span class="qa-private">Private</span>' : ''
      }</p>
      <h2 class="qa-q${entry.question.length > 320 ? ' is-long' : ''}">${escapeHtml(entry.question.trim())}</h2>
    </div>
  </header>
  <p class="qa-by">Leo&scaron; &middot; ${escapeHtml(entry.answeredOn)}</p>
  <div class="prose">
${entry.answerHtml}
  </div>
</article>`,
    )
    .join('\n')

  const count = `${entries.length} ${entries.length === 1 ? 'answer' : 'answers'}`
  return page(
    'Members’ Q&A — Koblich Chronicles',
    `Q&A  ·  ${today}`,
    `${cover({
      kicker: 'Members’ Q&A',
      title: 'Questions & answers',
      lede: `${count} from the members’ Q&A, newest first.`,
      meta: [
        { label: 'Answered by', value: SELLER.name },
        { label: 'As of', value: today },
        { label: 'Read online', value: siteHost() },
      ],
    })}
${contents}
${answers}
${endnote([
  `<strong>Members&rsquo; Q&amp;A</strong> &middot; ${count}, answered in writing by ${escapeHtml(SELLER.name)}; downloaded ${escapeHtml(today)}.${
    entries.some((entry) => entry.mine && entry.keepPrivate)
      ? ' Questions marked Private are in your copy only.'
      : ''
  } Online: <a href="${escapeHtml(url)}">${escapeHtml(url.replace(/^https?:\/\//, ''))}</a>`,
])}`,
  )
}

/** Everything that decides how a PDF looks, besides its content — part of the cache key. */
export const designFingerprint = (): string => `${LAYOUT_VERSION}:${styles('')}:${COVER_RING}`
