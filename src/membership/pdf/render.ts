import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

/**
 * HTML → PDF with headless Chromium (the same engine the chart export uses).
 *
 * The page is served to the browser from memory: the document and its images are
 * answered by a request handler, every other request is refused and scripts are off,
 * so rendering never depends on — or reaches — the network.
 */

export type PdfAsset = { body: Buffer; contentType: string }

/** Where the browser believes the document lives. Never resolved: every request is intercepted. */
export const PDF_ORIGIN = 'https://member-pdf.invalid'

const RENDER_TIMEOUT_MS = 90_000

const BROWSER_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--font-render-hinting=none',
]
/** What the chart export launches with — the fallback if a normal launch fails in the container */
const SINGLE_PROCESS_ARGS = ['--single-process', '--no-zygote']

const renderOnce = async (
  html: string,
  assets: Map<string, PdfAsset>,
  extraArgs: string[],
): Promise<Buffer> => {
  const browser = await chromium.launch({ headless: true, args: [...BROWSER_ARGS, ...extraArgs] })
  try {
    const context = await browser.newContext({ javaScriptEnabled: false })
    const page = await context.newPage()

    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== PDF_ORIGIN) return route.abort()
      if (url.pathname === '/') {
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
      }
      const asset = assets.get(url.pathname)
      return asset
        ? route.fulfill({ status: 200, contentType: asset.contentType, body: asset.body })
        : route.fulfill({ status: 404, body: '' })
    })

    await page.goto(`${PDF_ORIGIN}/`, { waitUntil: 'load', timeout: RENDER_TIMEOUT_MS })
    await page.evaluate(() => document.fonts.ready).catch(() => undefined)

    return await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      // Headings become bookmarks, and the text stays selectable in reading order
      outline: true,
      tagged: true,
    })
  } finally {
    await browser.close().catch(() => undefined)
  }
}

// One browser at a time: the backend runs as a single small instance, and two Chromiums
// rendering side by side would compete for its memory.
let queue: Promise<unknown> = Promise.resolve()

export const renderPdf = (html: string, assets: Map<string, PdfAsset>): Promise<Buffer> => {
  const job = queue.then(async () => {
    try {
      return await renderOnce(html, assets, [])
    } catch (firstError) {
      console.error('[membership] PDF render failed, retrying single-process:', firstError)
      return renderOnce(html, assets, SINGLE_PROCESS_ARGS)
    }
  })
  queue = job.catch(() => undefined)
  return job
}

// ------------------------------------------------------------------------- cache

const CACHE_DIR = path.join(os.tmpdir(), 'kc-member-pdf')
const KEEP_FILES = 60

const inFlight = new Map<string, Promise<Buffer>>()

const prune = async (): Promise<void> => {
  const names = (await fs.readdir(CACHE_DIR)).filter((name) => name.endsWith('.pdf'))
  if (names.length <= KEEP_FILES) return
  const files = await Promise.all(
    names.map(async (name) => {
      const file = path.join(CACHE_DIR, name)
      return { file, used: (await fs.stat(file)).mtimeMs }
    }),
  )
  files.sort((a, b) => b.used - a.used)
  await Promise.all(files.slice(KEEP_FILES).map(({ file }) => fs.rm(file, { force: true })))
}

/**
 * A PDF is built once per version of its content and then served from disk: `key`
 * must change whenever the content does. Simultaneous requests for the same document
 * share one render.
 */
export const cachedPdf = (key: string, build: () => Promise<Buffer>): Promise<Buffer> => {
  const running = inFlight.get(key)
  if (running) return running

  const job = (async () => {
    const file = path.join(CACHE_DIR, `${key}.pdf`)
    const hit = await fs.readFile(file).catch(() => null)
    if (hit && hit.length > 0) {
      const now = new Date()
      void fs.utimes(file, now, now).catch(() => undefined)
      return hit
    }

    const pdf = await build()
    try {
      await fs.mkdir(CACHE_DIR, { recursive: true })
      const partial = `${file}.${process.pid}.tmp`
      await fs.writeFile(partial, pdf)
      await fs.rename(partial, file)
      await prune()
    } catch {
      // The cache is a convenience — the PDF is still returned
    }
    return pdf
  })().finally(() => inFlight.delete(key))

  inFlight.set(key, job)
  return job
}
