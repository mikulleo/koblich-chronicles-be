import type { Payload } from 'payload'

import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'

/**
 * Screenshots for the member PDFs.
 *
 * A note can carry dozens of full-size PNG screenshots; put into a PDF as they are
 * they would make it tens of megabytes. Each image is read straight from the uploads
 * folder, scaled down to what the page can actually show, and stored as a high-quality
 * JPEG (or left alone when that would not make it smaller).
 */

/** The text column is 178 mm wide: 2000 px across is ~285 dpi, sharp on screen and in print. */
const MAX_WIDTH = 2000
const MAX_HEIGHT = 2800
const FETCH_TIMEOUT_MS = 20_000

export type MediaDoc = {
  id?: number | string
  url?: string | null
  filename?: string | null
  mimeType?: string | null
  alt?: string | null
}

export type PdfImage = {
  body: Buffer
  contentType: string
  width: number
  height: number
}

type LexicalNode = {
  type?: string
  relationTo?: string
  value?: unknown
  children?: LexicalNode[]
  [key: string]: unknown
}

const rootOf = (data: unknown): LexicalNode | null => {
  const root = (data as { root?: LexicalNode } | null | undefined)?.root
  return root && typeof root === 'object' ? root : null
}

const walk = (node: LexicalNode, visit: (node: LexicalNode) => void): void => {
  visit(node)
  if (Array.isArray(node.children)) for (const child of node.children) walk(child, visit)
}

const isMediaUpload = (node: LexicalNode): boolean =>
  node.type === 'upload' && (node.relationTo ?? 'media') === 'media'

/** Every image placed in a piece of rich text (uploads already filled in with their media row). */
export const mediaIn = (data: unknown): MediaDoc[] => {
  const root = rootOf(data)
  if (!root) return []
  const found: MediaDoc[] = []
  walk(root, (node) => {
    if (!isMediaUpload(node) || !node.value || typeof node.value !== 'object') return
    const media = node.value as MediaDoc
    if (media.mimeType?.startsWith('image')) found.push(media)
  })
  return found
}

/**
 * Rich text as it sits in the admin's form holds only the IDs of its images. This
 * returns a copy with the media rows filled in, the way a saved document is read.
 */
export const populateUploads = async (payload: Payload, data: unknown): Promise<unknown> => {
  const root = rootOf(data)
  if (!root) return data
  const copy = JSON.parse(JSON.stringify(data)) as { root: LexicalNode }

  const pending: LexicalNode[] = []
  walk(copy.root, (node) => {
    if (isMediaUpload(node) && (typeof node.value === 'number' || typeof node.value === 'string')) {
      pending.push(node)
    }
  })
  if (pending.length === 0) return copy

  const ids = [...new Set(pending.map((node) => node.value as number | string))]
  const found = await payload.find({
    collection: 'media',
    where: { id: { in: ids } },
    limit: ids.length,
    depth: 0,
    overrideAccess: true,
  })
  const byId = new Map(found.docs.map((doc) => [String(doc.id), doc]))
  for (const node of pending) node.value = byId.get(String(node.value)) ?? null
  return copy
}

const uploadsDir = (payload: Payload): string => {
  const configured =
    payload.collections.media?.config.upload?.staticDir || process.env.PAYLOAD_UPLOADS_DIR || 'media'
  return path.isAbsolute(configured) ? configured : path.resolve(process.cwd(), configured)
}

const serverURL = (): string =>
  (
    process.env.PAYLOAD_PUBLIC_SERVER_URL ||
    process.env.NEXT_PUBLIC_SERVER_URL ||
    'https://koblich-chronicles-be-production.up.railway.app'
  ).replace(/\/$/, '')

/** The original file: from the uploads folder, or over HTTP when it is not on this disk. */
const readOriginal = async (payload: Payload, media: MediaDoc): Promise<Buffer | null> => {
  if (media.filename) {
    // basename: a stored filename must never walk out of the uploads folder
    const onDisk = path.join(uploadsDir(payload), path.basename(media.filename))
    const file = await fs.readFile(onDisk).catch(() => null)
    if (file) return file
  }
  if (!media.url) return null
  const url = /^https?:\/\//i.test(media.url)
    ? media.url
    : `${serverURL()}${media.url.startsWith('/') ? '' : '/'}${media.url}`
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!response.ok) return null
    return Buffer.from(await response.arrayBuffer())
  } catch {
    return null
  }
}

const CONTENT_TYPES: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
}

const prepare = async (original: Buffer): Promise<PdfImage | null> => {
  try {
    const meta = await sharp(original, { failOn: 'none' }).metadata()
    const width = meta.width ?? 0
    const height = meta.height ?? 0
    if (!width || !height) return null

    const fits = width <= MAX_WIDTH && height <= MAX_HEIGHT
    const asIs: PdfImage | null =
      fits && meta.format && CONTENT_TYPES[meta.format]
        ? { body: original, contentType: CONTENT_TYPES[meta.format] as string, width, height }
        : null
    // A JPEG that already fits would only lose quality by being compressed again
    if (asIs && meta.format === 'jpeg') return asIs

    const { data, info } = await sharp(original, { failOn: 'none' })
      .rotate()
      .resize({ width: MAX_WIDTH, height: MAX_HEIGHT, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      // 4:4:4 keeps thin coloured chart lines and small text crisp
      .jpeg({ quality: 88, chromaSubsampling: '4:4:4', mozjpeg: true })
      .toBuffer({ resolveWithObject: true })

    // Small flat-colour screenshots are sometimes smaller (and sharper) as the PNG they were
    if (asIs && asIs.body.length <= data.length) return asIs
    return { body: data, contentType: 'image/jpeg', width: info.width, height: info.height }
  } catch {
    return null
  }
}

/**
 * Loads and prepares every image of a document. The result is keyed by media ID;
 * an image that could not be read is simply missing from it.
 */
export const loadImages = async (
  payload: Payload,
  media: MediaDoc[],
): Promise<Map<string, PdfImage>> => {
  const unique = new Map<string, MediaDoc>()
  for (const doc of media) if (doc.id !== undefined) unique.set(String(doc.id), doc)

  const images = new Map<string, PdfImage>()
  const queue = [...unique.entries()]
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [id, doc] = next
      const original = await readOriginal(payload, doc)
      const image = original ? await prepare(original) : null
      if (image) images.set(id, image)
      else payload.logger.warn(`[membership] PDF: image ${id} (${doc.filename ?? doc.url}) could not be read`)
    }
  }
  await Promise.all([worker(), worker(), worker()])
  return images
}
