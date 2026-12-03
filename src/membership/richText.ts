// Payload re-exports lexical; the bare 'lexical' package is not a direct dependency
// and only resolved locally through pnpm hoisting (it broke the Railway build).
import type { SerializedEditorState } from '@payloadcms/richtext-lexical/lexical'

import {
  BlockquoteFeature,
  BoldFeature,
  FixedToolbarFeature,
  HeadingFeature,
  HorizontalRuleFeature,
  InlineToolbarFeature,
  ItalicFeature,
  lexicalEditor,
  LinkFeature,
  OrderedListFeature,
  ParagraphFeature,
  UnderlineFeature,
  UnorderedListFeature,
  UploadFeature,
} from '@payloadcms/richtext-lexical'
import { convertLexicalToHTML, defaultHTMLConverters } from '@payloadcms/richtext-lexical/html'

/**
 * Editor used for everything Leoš writes for members (weekly notes, Q&A answers):
 * headings, lists, quotes, links and images (index / group charts).
 */
export const memberContentEditor = lexicalEditor({
  features: () => [
    ParagraphFeature(),
    HeadingFeature({ enabledHeadingSizes: ['h2', 'h3', 'h4'] }),
    BoldFeature(),
    ItalicFeature(),
    UnderlineFeature(),
    UnorderedListFeature(),
    OrderedListFeature(),
    BlockquoteFeature(),
    HorizontalRuleFeature(),
    LinkFeature({ enabledCollections: [] }),
    UploadFeature({ collections: { media: { fields: [] } } }),
    FixedToolbarFeature(),
    InlineToolbarFeature(),
  ],
})

const escapeAttr = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

/** Public base URL of this backend — media URLs are stored relative to it. */
const mediaBaseURL = (): string =>
  (
    process.env.PAYLOAD_PUBLIC_SERVER_URL ||
    process.env.NEXT_PUBLIC_SERVER_URL ||
    'https://koblich-chronicles-be-production.up.railway.app'
  ).replace(/\/$/, '')

const absoluteURL = (url: string): string =>
  /^https?:\/\//i.test(url) ? url : `${mediaBaseURL()}${url.startsWith('/') ? '' : '/'}${url}`

export const isEmptyRichText = (data: unknown): boolean => {
  const root = (data as SerializedEditorState | null | undefined)?.root
  if (!root || !Array.isArray(root.children) || root.children.length === 0) return true
  return root.children.every((node) => {
    const children = (node as { children?: unknown[] }).children
    return node.type === 'paragraph' && (!Array.isArray(children) || children.length === 0)
  })
}

/** The media row behind an image placed in rich text */
export type RichTextImage = {
  id?: number | string
  url?: string | null
  alt?: string | null
  filename?: string | null
  mimeType?: string | null
}

/**
 * Lexical → HTML for the frontend and for emails. Images get absolute URLs and a
 * plain <img> (email clients don't understand <picture>), links open in a new tab.
 *
 * `renderImage` replaces the <img> — the PDFs use it to point at their own prepared
 * copy of each screenshot.
 */
export const richTextToHTML = (
  data: unknown,
  renderImage?: (media: RichTextImage) => string,
): string => {
  if (isEmptyRichText(data)) return ''

  return convertLexicalToHTML({
    data: data as SerializedEditorState,
    disableContainer: true,
    converters: {
      ...defaultHTMLConverters,
      upload: ({ node }) => {
        const doc = node.value
        if (!doc || typeof doc !== 'object') return ''
        const media = doc as RichTextImage
        if (!media.url) return ''
        const url = escapeAttr(absoluteURL(media.url))
        if (!media.mimeType?.startsWith('image')) {
          return `<a href="${url}" target="_blank" rel="noopener noreferrer">${escapeAttr(media.filename ?? 'Download')}</a>`
        }
        if (renderImage) return renderImage(media)
        return `<img src="${url}" alt="${escapeAttr(media.alt ?? '')}" style="max-width: 100%; height: auto; border-radius: 6px;" />`
      },
    },
  })
}
