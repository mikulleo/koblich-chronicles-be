/**
 * Bulk chart + trade importer for Koblich Chronicles.
 *
 * Usage (from koblich-chronicles-be):
 *   pnpm import-charts charts-inbox init       # write a prefilled .md template per ticker-day
 *   pnpm import-charts charts-inbox dry-run    # validate + show computed trades, no DB writes
 *   pnpm import-charts charts-inbox            # import for real
 *   pnpm import-charts charts-inbox no-ai move
 *
 * Filename convention (strict): YYYYMMDD_TICKER_timeframe[_an].(png|jpg|jpeg|webp)
 *   20260622_AAPL_daily.png      -> base chart
 *   20260622_AAPL_daily_an.png   -> annotated version, attached to the base chart above
 *
 * Metadata comes from ONE sidecar per ticker-day: 20260622_AAPL.md covers the daily, weekly, …
 * charts of that day. Recognised headings (## ...): "Setup / Entry", "Trend", "Fundamentals",
 * "Other", "Chart Role", "Tags" (comma-separated, must already exist) and "Trades".
 * Sections above the first "# daily" / "# weekly" … heading apply to every chart of the day;
 * the same section under a timeframe heading replaces it for that chart (tags are added).
 * AI vision pre-fill (Claude) fills only the note fields left blank. Disable with no-ai.
 *
 * "Trades" lists the day's fills in the order they happened (sell + re-buy, partial + add, …).
 * Every trade touched that day gets all of the day's charts in relatedCharts:
 *   buy  -> opens a new trade; shares = floor(EQUITY × size% / price)
 *   sell -> exits from the open trades oldest-first (FIFO), closing each fully before the next;
 *           shares = round(original shares of those trades × size%)
 */

import path from 'path'
import fs from 'fs/promises'
import { existsSync, accessSync, constants } from 'fs'
import { getPayload } from 'payload'
import type { File, Payload } from 'payload'
import config from '@payload-config'

// ---------------------------------------------------------------------------
// Types & constants
// ---------------------------------------------------------------------------

type Timeframe = 'daily' | 'weekly' | 'monthly' | 'intraday' | 'other'

const VALID_TIMEFRAMES: Timeframe[] = ['daily', 'weekly', 'monthly', 'intraday', 'other']
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp']

// Mirrors Charts.notes.tradeStory.chartRole
const CHART_ROLES = [
  'entry',
  'management',
  'stopAdjustment',
  'exit',
  'analysis',
  'context',
  'reference',
] as const
type ChartRole = (typeof CHART_ROLES)[number]

// Mirrors Trades.exits.reason
const EXIT_REASONS = ['strength', 'stop', 'backstop', 'violation', 'other'] as const
type ExitReason = (typeof EXIT_REASONS)[number]

// Account equity in dollars; a buy's size% is a fraction of this.
const EQUITY = Number(process.env.IMPORT_EQUITY) || 100000

// Stored on each new trade as targetPositionSize — the base its normalized metrics use.
const TARGET_POSITION_SIZE = Number(process.env.IMPORT_POSITION_SIZE) || 25000

// Trades and charts are always stamped at 14:00 Prague time — the same wall-clock time the
// admin date pickers produce for the existing records.
const TRADE_TIME_ZONE = 'Europe/Prague'
const TRADE_HOUR = 14

interface ParsedName {
  filename: string
  date: string // ISO yyyy-mm-dd
  symbol: string
  timeframe: Timeframe
  annotated: boolean
  baseKey: string // date_symbol_timeframe — links base + annotated
}

interface ChartNotes {
  setupEntry?: string
  trend?: string
  fundamentals?: string
  other?: string
}

const NOTE_KEYS: (keyof ChartNotes)[] = ['setupEntry', 'trend', 'fundamentals', 'other']

interface TradeAction {
  action: 'buy' | 'sell'
  price: number
  size?: number // percent, 0-100: buy → of EQUITY, sell → of the open trades' original shares
  shares?: number // explicit share count; overrides size
  stop?: number
  reason?: ExitReason
  tradeIds?: number[] // sell only: restrict to these trades, in this order
  notes?: string
}

// What one chart gets from the sidecar.
interface ChartFields {
  notes: ChartNotes
  tags: string[]
  chartRole?: ChartRole
}

interface DaySidecar {
  shared: ChartFields
  byTimeframe: Map<Timeframe, ChartFields>
  trades: TradeAction[]
}

interface Options {
  dir: string
  init: boolean
  dryRun: boolean
  useAi: boolean
  move: boolean
  createNewTags: boolean
}

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

function parseArgs(): Options {
  // NOTE: `payload run` parses argv with minimist and forwards only *positional*
  // args to this script — anything starting with `--` is stripped. So flags are
  // accepted as bare words (e.g. `... charts-inbox dry-run move`) and via env vars.
  // The `--flag` forms still work when running the file directly with a TS runner.
  const argv = process.argv.slice(2)
  const positional = argv.filter((a) => !a.startsWith('--'))

  // First bare positional that isn't a known flag-word is the directory.
  const FLAG_WORDS = new Set(['init', 'dry-run', 'dry', 'no-ai', 'move', 'no-new-tags'])
  const dirArg = positional.find((a) => !FLAG_WORDS.has(a.toLowerCase()))

  const tokens = new Set(
    argv
      .map((a) => a.replace(/^--/, '').toLowerCase())
      .concat(positional.map((a) => a.toLowerCase())),
  )
  const has = (name: string, env: string) =>
    tokens.has(name) || ['1', 'true', 'yes'].includes((process.env[env] || '').toLowerCase())

  return {
    dir: path.resolve(process.cwd(), dirArg || process.env.IMPORT_DIR || 'charts-inbox'),
    init: has('init', 'IMPORT_INIT'),
    dryRun: has('dry-run', 'IMPORT_DRY_RUN') || tokens.has('dry'),
    useAi: !has('no-ai', 'IMPORT_NO_AI'),
    move: has('move', 'IMPORT_MOVE'),
    createNewTags: !has('no-new-tags', 'IMPORT_NO_NEW_TAGS'),
  }
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

// ISO yyyy-mm-dd -> that day at TRADE_HOUR:00 in TRADE_TIME_ZONE, as a UTC ISO string.
function atTradeTime(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number]
  const guess = Date.UTC(y, m - 1, d, TRADE_HOUR)
  // Read the guess back as wall-clock time in the zone; the difference is the zone's offset.
  const parts: Record<string, string> = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TRADE_TIME_ZONE,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(guess))
      .map((p) => [p.type, p.value]),
  )
  const wall = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!)
  return new Date(guess - (wall - guess)).toISOString()
}

// Accepts YYYY-MM-DD or YYYYMMDD; returns ISO yyyy-mm-dd or null.
function parseDate(raw: string): string | null {
  const m = raw.trim().match(/^(\d{4})-?(\d{2})-?(\d{2})$/)
  if (!m) return null
  const iso = `${m[1]}-${m[2]}-${m[3]}`
  const check = new Date(`${iso}T00:00:00Z`)
  return !Number.isNaN(check.getTime()) && check.toISOString().startsWith(iso) ? iso : null
}

// ---------------------------------------------------------------------------
// Filename parsing (strict)
// ---------------------------------------------------------------------------

function parseFilename(filename: string): ParsedName | { error: string; filename: string } {
  const ext = path.extname(filename).toLowerCase()
  const stem = path.basename(filename, ext)
  const parts = stem.split('_')

  // Expect: DATE _ SYMBOL _ TIMEFRAME [ _ an ]
  const annotated = parts[parts.length - 1]?.toLowerCase() === 'an'
  const core = annotated ? parts.slice(0, -1) : parts

  if (core.length !== 3) {
    return {
      filename,
      error: `Expected YYYYMMDD_TICKER_timeframe[_an], got "${stem}"`,
    }
  }

  const [rawDate, rawSymbol, rawTimeframe] = core as [string, string, string]

  if (!/^\d{8}$/.test(rawDate)) {
    return { filename, error: `Bad date segment "${rawDate}" (need YYYYMMDD)` }
  }
  const iso = parseDate(rawDate)
  if (!iso) {
    return { filename, error: `Invalid date "${rawDate}"` }
  }

  const timeframe = rawTimeframe.toLowerCase() as Timeframe
  if (!VALID_TIMEFRAMES.includes(timeframe)) {
    return {
      filename,
      error: `Unknown timeframe "${rawTimeframe}" (allowed: ${VALID_TIMEFRAMES.join(', ')})`,
    }
  }

  const symbol = rawSymbol.toUpperCase()

  return {
    filename,
    date: iso,
    symbol,
    timeframe,
    annotated,
    baseKey: `${rawDate}_${symbol}_${timeframe}`,
  }
}

// ---------------------------------------------------------------------------
// Sidecar markdown (one per ticker-day)
// ---------------------------------------------------------------------------

const HEADING_MAP: Record<string, keyof ChartNotes | 'tags' | 'chartRole' | 'trades'> = {
  'setup / entry': 'setupEntry',
  'setup/entry': 'setupEntry',
  setup: 'setupEntry',
  entry: 'setupEntry',
  trend: 'trend',
  fundamentals: 'fundamentals',
  other: 'other',
  tags: 'tags',
  'chart role': 'chartRole',
  role: 'chartRole',
  trades: 'trades',
  trade: 'trades',
}

// 20260622_AAPL.md — shared by every chart of AAPL on 2026-06-22.
function daySidecarPath(dir: string, date: string, symbol: string): string {
  return path.join(dir, `${date.replace(/-/g, '')}_${symbol}.md`)
}

// 20260622_AAPL_daily.md — the old one-per-chart sidecar, no longer read.
function legacySidecarPath(imagePath: string): string {
  return imagePath.replace(path.extname(imagePath), '.md')
}

const TRADE_KEYS = ['action', 'price', 'size', 'shares', 'stop', 'reason', 'trade', 'notes']

// Splits the Trades section into one key/value block per fill. Every "action:" line starts
// a new block, so a fill is added by copying the block.
function splitTradeBlocks(body: string): Record<string, string>[] {
  const blocks: { seen: Set<string>; fields: Record<string, string> }[] = []
  for (const line of body.split('\n')) {
    if (!line.trim()) continue
    const m = line.match(/^\s*([a-z]+)\s*:\s*(.*?)\s*$/i)
    if (!m) throw new Error(`Trades: can't read "${line.trim()}" — expected "key: value"`)
    const key = m[1]!.toLowerCase() === 'note' ? 'notes' : m[1]!.toLowerCase()
    if (!TRADE_KEYS.includes(key)) {
      throw new Error(`Trades: unknown key "${m[1]}" (allowed: ${TRADE_KEYS.join(', ')})`)
    }
    let current = blocks[blocks.length - 1]
    if (!current || (key === 'action' && current.seen.has('action'))) {
      current = { seen: new Set(), fields: {} }
      blocks.push(current)
    } else if (current.seen.has(key)) {
      throw new Error(`Trades: "${key}" appears twice in one fill — start each fill with "action:"`)
    }
    current.seen.add(key)
    if (m[2]) current.fields[key] = m[2]
  }
  // Untouched template blocks are all blank.
  return blocks.map((b) => b.fields).filter((f) => Object.keys(f).length > 0)
}

function parseTradeBlock(fields: Record<string, string>): TradeAction {
  // Tolerate "$123.45", "50%", "1,234.5"
  const num = (key: string): number | undefined => {
    const raw = fields[key]
    if (raw === undefined) return undefined
    const n = Number(raw.replace(/[$%,\s]/g, ''))
    if (!Number.isFinite(n)) throw new Error(`"${key}: ${raw}" is not a number`)
    return n
  }

  const action = fields.action?.toLowerCase()
  if (action !== 'buy' && action !== 'sell') {
    throw new Error(`"action" must be buy or sell (got "${fields.action ?? ''}")`)
  }

  const price = num('price')
  if (!price || price <= 0) throw new Error('"price" is required and must be > 0')

  const size = num('size')
  if (size !== undefined && (size <= 0 || size > 100)) {
    throw new Error('"size" must be a percentage in (0, 100]')
  }

  const shares = num('shares')
  if (shares !== undefined && (!Number.isInteger(shares) || shares <= 0)) {
    throw new Error('"shares" must be a positive whole number')
  }
  if (size === undefined && shares === undefined) throw new Error('needs "size" or "shares"')

  const notes = fields.notes

  if (action === 'buy') {
    if (fields.reason || fields.trade) throw new Error('"reason" and "trade" apply to sells only')
    const stop = num('stop')
    if (!stop || stop <= 0) throw new Error('"stop" is required for a buy')
    if (stop >= price) throw new Error(`stop ${stop} must be below the buy price ${price}`)
    return { action, price, size, shares, stop, notes }
  }

  if (fields.stop) throw new Error('"stop" applies to buys only')
  const reason = fields.reason?.toLowerCase() as ExitReason | undefined
  if (reason && !EXIT_REASONS.includes(reason)) {
    throw new Error(`"reason" must be one of ${EXIT_REASONS.join(', ')}`)
  }
  let tradeIds: number[] | undefined
  if (fields.trade) {
    tradeIds = fields.trade
      .split(/[,\s]+/)
      .filter(Boolean)
      .map((raw) => {
        const id = Number(raw.replace(/^#/, ''))
        if (!Number.isInteger(id) || id <= 0)
          throw new Error(`"trade: ${fields.trade}" — expected trade IDs like 583, 590`)
        return id
      })
  }
  return { action, price, size, shares, reason, tradeIds, notes }
}

function parseTradesSection(body: string): TradeAction[] {
  const blocks = splitTradeBlocks(body)
  return blocks.map((fields, i) => {
    try {
      return parseTradeBlock(fields)
    } catch (err) {
      throw new Error(
        `Trades${blocks.length > 1 ? ` (fill ${i + 1})` : ''}: ${(err as Error).message}`,
      )
    }
  })
}

const emptyFields = (): ChartFields => ({ notes: {}, tags: [] })

async function readDaySidecar(mdPath: string, timeframes: Timeframe[]): Promise<DaySidecar | null> {
  if (!existsSync(mdPath)) return null

  // HTML comments hold the template's help text — never part of the data.
  const raw = (await fs.readFile(mdPath, 'utf8')).replace(/<!--[\s\S]*?-->/g, '')
  const sidecar: DaySidecar = { shared: emptyFields(), byTimeframe: new Map(), trades: [] }

  let scope: Timeframe | null = null // null = shared by all charts of the day
  let heading: string | null = null
  let body: string[] = []

  const flush = () => {
    if (heading === null) return
    const text = body.join('\n').trim()
    const key = HEADING_MAP[heading]
    if (!key) {
      throw new Error(
        `Unknown section "## ${heading}" (allowed: Setup / Entry, Trend, Fundamentals, Other, Chart Role, Tags, Trades)`,
      )
    }
    if (!text) return
    if (key === 'trades') {
      if (scope)
        throw new Error(
          `"## Trades" belongs above the "# ${scope}" heading — it covers the whole day`,
        )
      sidecar.trades = parseTradesSection(text)
      return
    }
    const target = scope ? sidecar.byTimeframe.get(scope)! : sidecar.shared
    if (key === 'tags') {
      target.tags = text
        .split(/[,\n]/)
        .map((t) => t.replace(/^[-*]\s*/, '').trim())
        .filter(Boolean)
    } else if (key === 'chartRole') {
      const role = CHART_ROLES.find((r) => r.toLowerCase() === text.toLowerCase())
      if (!role) throw new Error(`Chart Role "${text}" — must be one of ${CHART_ROLES.join(', ')}`)
      target.chartRole = role
    } else {
      target.notes[key] = text
    }
  }

  for (const line of raw.split('\n')) {
    const h1 = line.match(/^#\s+(.+?)\s*$/)
    const h2 = line.match(/^##\s+(.+?)\s*$/)
    if (h1) {
      flush()
      heading = null
      // "# daily" etc. opens that chart's own block; any other H1 (the title) is ignored.
      const tf = h1[1]!.toLowerCase() as Timeframe
      if (VALID_TIMEFRAMES.includes(tf)) {
        if (!timeframes.includes(tf)) {
          throw new Error(`"# ${tf}" block but there is no ${tf} chart for this day`)
        }
        scope = tf
        if (!sidecar.byTimeframe.has(tf)) sidecar.byTimeframe.set(tf, emptyFields())
      }
    } else if (h2) {
      flush()
      heading = h2[1]!.trim().toLowerCase()
      body = []
    } else if (heading !== null) {
      body.push(line)
    }
  }
  flush()

  return sidecar
}

// Shared sections, overridden per field by the timeframe's own block; tags are combined.
function fieldsFor(sidecar: DaySidecar | null, timeframe: Timeframe): ChartFields {
  if (!sidecar) return emptyFields()
  const own = sidecar.byTimeframe.get(timeframe) ?? emptyFields()
  const notes: ChartNotes = { ...sidecar.shared.notes }
  for (const key of NOTE_KEYS) if (own.notes[key]) notes[key] = own.notes[key]
  return {
    notes,
    tags: Array.from(new Set([...sidecar.shared.tags, ...own.tags])),
    chartRole: own.chartRole ?? sidecar.shared.chartRole,
  }
}

function renderTemplate(
  date: string,
  symbol: string,
  timeframes: Timeframe[],
  tagNames: string[],
): string {
  return `# ${symbol} · ${date} · ${timeframes.join(', ')}
<!-- Sections below apply to every chart of the day. To give one chart its own text,
     put the section under its "# ${timeframes[0]}" heading at the bottom instead — it
     replaces the shared text for that chart only (Tags there are added to the shared ones). -->

## Setup / Entry


## Trend


## Fundamentals


## Other


## Chart Role
<!-- ${CHART_ROLES.join(' | ')}
     Leave blank: buys only → entry, sells only → exit, both → management, no trade → reference -->


## Tags
<!-- Comma-separated; must match existing tags (case-insensitive):
     ${tagNames.join(', ')} -->


## Trades
<!-- One block per fill, in the order they happened today (all stamped ${date} 14:00 Prague).
     Copy the block for each extra fill — e.g. sell then re-buy, partial sell + add, two buys.
     Blank "action" = charts only.
     buy:  price, size (% of $${EQUITY.toLocaleString('en-US')} equity), stop
           → shares = floor(${EQUITY} × size% / price); every buy opens its own trade
     sell: price, size (% of the open trades' original shares), reason (optional)
           → taken from the open trades oldest-first, closing each fully before the next;
             size 100 = sell everything left
     reason: ${EXIT_REASONS.join(' | ')}
     Optional: "shares: N" instead of size · "trade: 583, 590" sells only from those
     trades, in that order · "notes: …" → trade notes (buy) / exit notes (sell). -->
action:
price:
size:
stop:
reason:

${timeframes.map((tf) => `# ${tf}\n\n`).join('\n')}`
}

// ---------------------------------------------------------------------------
// AI vision pre-fill
// ---------------------------------------------------------------------------

function mediaTypeFor(ext: string): string {
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  return 'image/png'
}

async function aiPrefill(
  buffer: Buffer,
  ext: string,
  symbol: string,
  timeframe: string,
  existingTags: string[],
  missing: { setupEntry: boolean; trend: boolean; fundamentals: boolean; other: boolean },
): Promise<ChartFields | null> {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.warn('  ⚠ ANTHROPIC_API_KEY not set — skipping AI pre-fill')
    return null
  }

  // Lazy import so --no-ai / missing key paths don't require the SDK.
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

  const wanted = (Object.keys(missing) as (keyof typeof missing)[]).filter((k) => missing[k])

  const prompt = `You are a technical-analysis assistant looking at a ${timeframe} stock chart for ${symbol} (a MarketSurge screenshot).

Return ONLY a JSON object (no markdown, no prose) with these keys:
${wanted.map((k) => `- "${k}"`).join('\n')}
- "tags": array of short lowercase tag strings

For the note fields, write concise, factual observations (2-4 sentences each) a swing trader would jot down. Do not invent fundamentals you cannot see; if a field is not determinable from the chart, use an empty string.

For tags, strongly prefer reusing these existing tags where they apply: ${
    existingTags.length ? existingTags.join(', ') : '(none yet)'
  }. Only introduce a new tag when clearly warranted. Use chart-pattern / setup vocabulary (e.g. breakout, pullback, base, vcp, gap-up).`

  try {
    const resp = await client.messages.create({
      model: 'claude-opus-5-5',
      // Opus 5.5 always thinks and thinking shares max_tokens — leave headroom
      // above the short JSON answer. Low effort suits this simple extraction.
      max_tokens: 4000,
      output_config: { effort: 'low' },
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: mediaTypeFor(ext) as 'image/png' | 'image/jpeg' | 'image/webp',
                data: buffer.toString('base64'),
              },
            },
            { type: 'text', text: prompt },
          ],
        },
      ],
    })

    const textBlock = resp.content.find((b) => b.type === 'text')
    if (!textBlock || textBlock.type !== 'text') return null

    // Be tolerant of a stray ```json fence.
    const jsonText = textBlock.text.replace(/```json\s*|\s*```/g, '').trim()
    const parsed = JSON.parse(jsonText)

    return {
      notes: {
        setupEntry: typeof parsed.setupEntry === 'string' ? parsed.setupEntry : undefined,
        trend: typeof parsed.trend === 'string' ? parsed.trend : undefined,
        fundamentals: typeof parsed.fundamentals === 'string' ? parsed.fundamentals : undefined,
        other: typeof parsed.other === 'string' ? parsed.other : undefined,
      },
      tags: Array.isArray(parsed.tags)
        ? parsed.tags.filter((t: unknown): t is string => typeof t === 'string' && t.trim() !== '')
        : [],
    }
  } catch (err) {
    console.warn(`  ⚠ AI pre-fill failed: ${(err as Error).message}`)
    return null
  }
}

// ---------------------------------------------------------------------------
// Payload lookups & upserts
// ---------------------------------------------------------------------------

async function findTicker(payload: Payload, symbol: string): Promise<number | null> {
  const existing = await payload.find({
    collection: 'tickers',
    where: { symbol: { equals: symbol } },
    limit: 1,
    depth: 0,
  })
  return existing.docs[0] ? (existing.docs[0].id as number) : null
}

async function findOrCreateTicker(payload: Payload, symbol: string): Promise<number> {
  const existing = await findTicker(payload, symbol)
  if (existing) return existing

  const created = await payload.create({
    collection: 'tickers',
    // name is required; placeholder = symbol, enrich later.
    // The imported chart archive is US listings — set the market explicitly so the
    // beforeChange hook derives providerSymbol without guessing.
    data: { symbol, name: symbol, market: 'us' },
    depth: 0,
  })
  console.log(`  + created ticker ${symbol}`)
  return created.id as number
}

// Existing tags, keyed by lowercased name. Loaded once; newly created tags are added to it.
type TagCache = Map<string, { id: number; name: string }>

async function loadTags(payload: Payload): Promise<TagCache> {
  const res = await payload.find({ collection: 'tags', limit: 1000, depth: 0, sort: 'name' })
  return new Map(
    res.docs.map((t) => [
      String(t.name).toLowerCase(),
      { id: t.id as number, name: String(t.name) },
    ]),
  )
}

// Sidecar tags are chosen from the template's list, so an unknown one is a typo — fail loudly.
function resolveSidecarTags(tags: TagCache, names: string[]): number[] {
  const unknown = names.filter((n) => !tags.has(n.toLowerCase()))
  if (unknown.length) {
    throw new Error(
      `Unknown tag(s): ${unknown.map((n) => `"${n}"`).join(', ')} — see the list in the template`,
    )
  }
  return names.map((n) => tags.get(n.toLowerCase())!.id)
}

async function resolveAiTags(
  payload: Payload,
  tags: TagCache,
  names: string[],
  createNew: boolean,
): Promise<number[]> {
  const ids: number[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (!name) continue
    const existing = tags.get(name.toLowerCase())
    if (existing) {
      ids.push(existing.id)
      continue
    }
    if (!createNew) {
      console.log(`  · skipping new AI tag "${name}" (no-new-tags)`)
      continue
    }
    const created = await payload.create({
      collection: 'tags',
      data: { name, color: '#9E9E9E' },
      depth: 0,
    })
    console.log(`  + created tag "${name}"`)
    tags.set(name.toLowerCase(), { id: created.id as number, name })
    ids.push(created.id as number)
  }
  return ids
}

// Returns true when the process can write to the configured uploads directory.
function uploadsLocallyWritable(): boolean {
  const dir = process.env.PAYLOAD_UPLOADS_DIR
  if (!dir) return false
  try {
    accessSync(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

// Cached JWT token for remote uploads (fetched once per run).
let remoteToken: string | null = null

async function getRemoteToken(): Promise<string> {
  if (remoteToken) return remoteToken

  const serverUrl = process.env.PAYLOAD_SERVER_URL
  const email = process.env.PAYLOAD_ADMIN_EMAIL
  const password = process.env.PAYLOAD_ADMIN_PASS
  if (!serverUrl || !email || !password) {
    throw new Error(
      'Remote upload required but PAYLOAD_SERVER_URL, PAYLOAD_ADMIN_EMAIL, or PAYLOAD_ADMIN_PASS is not set in .env.local',
    )
  }

  const res = await fetch(`${serverUrl}/api/users/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Payload login failed (${res.status}): ${body}`)
  }
  const json = (await res.json()) as { token?: string }
  if (!json.token) throw new Error('Payload login returned no token')
  remoteToken = json.token
  return remoteToken
}

async function uploadMediaViaApi(
  filePath: string,
  alt: string,
  sourceDate: string,
): Promise<number> {
  const serverUrl = process.env.PAYLOAD_SERVER_URL!
  const token = await getRemoteToken()

  const data = await fs.readFile(filePath)
  const ext = path.extname(filePath).toLowerCase()
  const form = new FormData()
  form.append('file', new Blob([data], { type: mediaTypeFor(ext) }), path.basename(filePath))
  form.append('alt', alt)
  form.append('sourceDate', new Date(sourceDate).toISOString())

  const res = await fetch(`${serverUrl}/api/media`, {
    method: 'POST',
    headers: { Authorization: `JWT ${token}` },
    body: form,
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Media API upload failed (${res.status}): ${body}`)
  }
  const json = (await res.json()) as { doc?: { id: number } }
  if (!json.doc?.id) throw new Error('Media API returned no doc.id')
  return json.doc.id
}

async function uploadMedia(
  payload: Payload,
  filePath: string,
  alt: string,
  sourceDate: string,
): Promise<number> {
  if (!uploadsLocallyWritable()) {
    return uploadMediaViaApi(filePath, alt, sourceDate)
  }

  const data = await fs.readFile(filePath)
  const ext = path.extname(filePath).toLowerCase()
  const file: File = {
    name: path.basename(filePath),
    data,
    mimetype: mediaTypeFor(ext),
    size: data.byteLength,
  }
  const doc = await payload.create({
    collection: 'media',
    data: { alt, sourceDate: new Date(sourceDate).toISOString() },
    file,
    depth: 0,
  })
  return doc.id as number
}

// ---------------------------------------------------------------------------
// Trade planning
// ---------------------------------------------------------------------------

interface LedgerTrade {
  label: string // "#583", or "new buy @ 37.95" until it is written
  id?: number
  shares: number // original size
  exited: number // includes exits planned in this run
}

type Step =
  | { kind: 'buy'; action: TradeAction; trade: LedgerTrade }
  | {
      kind: 'sell'
      action: TradeAction
      shares: number
      fills: { trade: LedgerTrade; shares: number; left: number }[]
    }

// Open trades per symbol, oldest first. Loaded from the DB on first use, then kept in step
// with what this run wrote (or, in a dry run, would have written), so a sell on a later day
// in the same batch sees the earlier days' buys and exits.
const ledger = new Map<string, LedgerTrade[]>()

const remaining = (t: LedgerTrade) => t.shares - t.exited

async function loadOpenTrades(payload: Payload, symbol: string): Promise<LedgerTrade[]> {
  const cached = ledger.get(symbol)
  if (cached) return cached

  const tickerId = await findTicker(payload, symbol)
  const res = tickerId
    ? await payload.find({
        collection: 'trades',
        where: {
          and: [
            { ticker: { equals: tickerId } },
            { status: { in: ['open', 'partial'] } },
            { didNotTrade: { not_equals: true } },
          ],
        },
        sort: ['entryDate', 'id'],
        limit: 100,
        depth: 0,
      })
    : { docs: [] }
  const open = res.docs.map((t) => ({
    label: `#${t.id}`,
    id: t.id as number,
    shares: t.shares,
    exited: (t.exits ?? []).reduce((sum, e) => sum + (Number(e.shares) || 0), 0),
  }))
  ledger.set(symbol, open)
  return open
}

function planBuy(action: TradeAction): LedgerTrade {
  const shares = action.shares ?? Math.floor((EQUITY * action.size!) / 100 / action.price)
  if (shares < 1) {
    throw new Error(
      `${action.size}% of $${EQUITY} at ${action.price} is less than one share — add "shares: N"`,
    )
  }
  return { label: `new buy @ ${action.price}`, shares, exited: 0 }
}

function planSell(
  symbol: string,
  action: TradeAction,
  open: LedgerTrade[],
): Step & { kind: 'sell' } {
  const live = open.filter((t) => remaining(t) > 0)
  const pool = action.tradeIds
    ? action.tradeIds.map((id) => {
        const t = live.find((o) => o.id === id)
        if (!t) throw new Error(`trade #${id} is not an open ${symbol} trade`)
        return t
      })
    : live
  if (!pool.length) throw new Error(`no open ${symbol} trade to sell from`)

  const available = pool.reduce((sum, t) => sum + remaining(t), 0)
  const original = pool.reduce((sum, t) => sum + t.shares, 0)
  let shares = action.shares ?? Math.round((original * action.size!) / 100)
  if (action.shares === undefined) {
    if (action.size === 100) shares = available
    // Rounding (e.g. 3 × 33%) can overshoot by a share; anything bigger is a mistake.
    else if (shares === available + 1) shares = available
    if (shares < 1) throw new Error(`${action.size}% of ${original} shares rounds to 0`)
  }
  if (shares > available) {
    throw new Error(
      `${shares} shares requested but only ${available} left in ${pool.map((t) => t.label).join(', ')}`,
    )
  }

  // FIFO: the oldest trade is closed fully before the next one is touched.
  const fills: { trade: LedgerTrade; shares: number; left: number }[] = []
  let toSell = shares
  for (const trade of pool) {
    if (!toSell) break
    const take = Math.min(toSell, remaining(trade))
    trade.exited += take
    toSell -= take
    fills.push({ trade, shares: take, left: remaining(trade) })
  }
  return { kind: 'sell', action, shares, fills }
}

// Plans the day's fills in order against copies of the open trades; the ledger itself only
// changes once the day is written (commitDay), so a validation error leaves it untouched.
async function planDay(payload: Payload, symbol: string, actions: TradeAction[]) {
  const open = (await loadOpenTrades(payload, symbol)).map((t) => ({ ...t }))
  const steps: Step[] = []
  for (const [i, action] of actions.entries()) {
    try {
      if (action.action === 'buy') {
        const trade = planBuy(action)
        open.push(trade)
        steps.push({ kind: 'buy', action, trade })
      } else {
        steps.push(planSell(symbol, action, open))
      }
    } catch (err) {
      const which = actions.length > 1 ? ` (fill ${i + 1})` : ''
      throw new Error(
        `${action.action === 'buy' ? 'Buy' : 'Sell'}${which}: ${(err as Error).message}`,
      )
    }
  }
  return { steps, open }
}

function commitDay(symbol: string, open: LedgerTrade[]) {
  ledger.set(
    symbol,
    open.filter((t) => remaining(t) > 0),
  )
}

const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`

function describeStep(symbol: string, step: Step): string {
  const a = step.action
  if (step.kind === 'buy') {
    const cost = step.trade.shares * a.price
    const risk = step.trade.shares * (a.price - a.stop!)
    return `BUY ${step.trade.shares} ${symbol} @ ${a.price} = ${money(cost)} (${((cost / EQUITY) * 100).toFixed(1)}% of equity) stop ${a.stop} — risk ${money(risk)} → new trade`
  }
  const fills = step.fills
    .map(
      (f) =>
        `${f.trade.label} ${f.shares}/${f.trade.shares} → ${f.left ? `${f.left} left` : 'closed'}`,
    )
    .join(', ')
  return `SELL ${step.shares} ${symbol} @ ${a.price}${a.reason ? ` (${a.reason})` : ''}: ${fills}`
}

function defaultChartRole(steps: Step[]): ChartRole {
  const buys = steps.some((s) => s.kind === 'buy')
  const sells = steps.some((s) => s.kind === 'sell')
  if (buys && sells) return 'management'
  return buys ? 'entry' : sells ? 'exit' : 'reference'
}

// One write per trade touched today: a new trade is created together with any exits it got
// later the same day, an existing one gets the day's exits appended. All of the day's charts
// are linked to each. Returns a line per write; on failure, says what was already written.
async function applyDay(
  payload: Payload,
  symbol: string,
  date: string,
  steps: Step[],
  chartIds: number[],
): Promise<string[]> {
  type ExitData = {
    price: number
    shares: number
    date: string
    reason?: ExitReason
    notes?: string
  }
  const writes = new Map<LedgerTrade, { buy?: TradeAction; exits: ExitData[] }>()
  for (const step of steps) {
    if (step.kind === 'buy') {
      writes.set(step.trade, { buy: step.action, exits: [] })
      continue
    }
    for (const fill of step.fills) {
      if (!writes.has(fill.trade)) writes.set(fill.trade, { exits: [] })
      writes.get(fill.trade)!.exits.push({
        price: step.action.price,
        shares: fill.shares,
        date: atTradeTime(date),
        ...(step.action.reason ? { reason: step.action.reason } : {}),
        ...(step.action.notes ? { notes: step.action.notes } : {}),
      })
    }
  }

  const done: string[] = []
  for (const [trade, { buy, exits }] of writes) {
    try {
      if (buy) {
        const tickerId = await findOrCreateTicker(payload, symbol)
        const created = await payload.create({
          collection: 'trades',
          data: {
            ticker: tickerId,
            type: 'long',
            status: 'open', // recomputed from the exits by the trade hooks
            entryDate: atTradeTime(date),
            entryPrice: buy.price,
            shares: trade.shares,
            initialStopLoss: buy.stop!,
            targetPositionSize: TARGET_POSITION_SIZE,
            ...(exits.length ? { exits } : {}),
            ...(buy.notes ? { notes: buy.notes } : {}),
            relatedCharts: chartIds,
          },
          depth: 0,
        })
        trade.id = created.id as number
        trade.label = `#${created.id}`
        done.push(`trade #${created.id} created (${created.status})`)
      } else {
        const id = trade.id!
        const existing = await payload.findByID({ collection: 'trades', id, depth: 0 })
        const related = (existing.relatedCharts ?? []).map((c) =>
          typeof c === 'object' ? c.id : c,
        )
        const updated = await payload.update({
          collection: 'trades',
          id,
          data: {
            exits: [...(existing.exits ?? []), ...exits],
            relatedCharts: Array.from(new Set([...related, ...chartIds])),
          },
          depth: 0,
        })
        done.push(`trade #${id} +${exits.length} exit(s) (${updated.status})`)
      }
    } catch (err) {
      const before = done.length ? `${done.join('; ')} — then ` : ''
      throw new Error(`${before}trade ${trade.label} failed: ${(err as Error).message}`)
    }
  }
  return done
}

// The server keeps trade stats in an in-memory snapshot that only its own trade hooks reset,
// so writes from this process need a nudge — otherwise the stats wait for the 10:00 refresh.
async function refreshServerStats() {
  const serverUrl = process.env.PAYLOAD_SERVER_URL
  if (!serverUrl) return
  try {
    const token = await getRemoteToken()
    const res = await fetch(`${serverUrl}/api/trades/stats/refresh`, {
      method: 'POST',
      headers: { Authorization: `JWT ${token}` },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    console.log('Server trade stats refreshed.')
  } catch (err) {
    console.warn(
      `⚠ Couldn't refresh the server's trade stats (${(err as Error).message}) — they update at 10:00 or on the next trade save`,
    )
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function mergeNotes(sidecar: ChartNotes, ai: ChartFields | null): ChartNotes {
  const notes: ChartNotes = { ...sidecar }
  // AI only fills fields the sidecar left empty.
  for (const key of NOTE_KEYS) {
    if (!notes[key] && ai?.notes[key]) notes[key] = ai.notes[key]
  }
  return notes
}

// All charts of one ticker on one day — they share one sidecar and one list of fills.
interface ChartGroup {
  key: string // date_symbol
  date: string
  symbol: string
  charts: { base: ParsedName; ann?: ParsedName }[]
}

async function writeTemplates(opts: Options, groups: ChartGroup[], payload: Payload) {
  const tagNames = Array.from((await loadTags(payload)).values()).map((t) => t.name)
  let written = 0
  for (const group of groups) {
    const mdPath = daySidecarPath(opts.dir, group.date, group.symbol)
    if (existsSync(mdPath)) {
      console.log(`  · ${path.basename(mdPath)} exists — left alone`)
      continue
    }
    const timeframes = group.charts.map((c) => c.base.timeframe)
    await fs.writeFile(mdPath, renderTemplate(group.date, group.symbol, timeframes, tagNames))
    console.log(`  + ${path.basename(mdPath)} (${timeframes.join(', ')})`)
    written++
  }
  console.log(`\nWrote ${written} template(s). Fill them in, then run with dry-run.`)
}

async function run() {
  const opts = parseArgs()
  console.log(`\nChart importer`)
  console.log(`  dir:     ${opts.dir}`)
  if (opts.init) {
    console.log(`  mode:    init (write templates)\n`)
  } else {
    console.log(`  dry-run: ${opts.dryRun}`)
    console.log(`  ai:      ${opts.useAi}`)
    console.log(`  move:    ${opts.move}`)
    console.log(`  equity:  $${EQUITY} (target position $${TARGET_POSITION_SIZE})\n`)
  }

  if (!existsSync(opts.dir)) {
    console.error(`Directory not found: ${opts.dir}`)
    process.exit(1)
  }

  const entries = await fs.readdir(opts.dir)
  const images = entries.filter((f) => IMAGE_EXTS.includes(path.extname(f).toLowerCase()))

  const errors: { filename: string; error: string }[] = []
  const parsed: ParsedName[] = []
  for (const f of images) {
    const result = parseFilename(f)
    if ('error' in result) errors.push(result)
    else parsed.push(result)
  }

  // Group annotated files by baseKey so we can attach them.
  const annotatedByKey = new Map<string, ParsedName>()
  for (const p of parsed) if (p.annotated) annotatedByKey.set(p.baseKey, p)

  // Chronological, so a buy is applied before a later sell of the same ticker.
  const bases = parsed
    .filter((p) => !p.annotated)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        VALID_TIMEFRAMES.indexOf(a.timeframe) - VALID_TIMEFRAMES.indexOf(b.timeframe),
    )

  // Annotated files with no matching base = orphans (warn).
  const baseKeys = new Set(bases.map((b) => b.baseKey))
  for (const [key, ann] of annotatedByKey) {
    if (!baseKeys.has(key)) {
      errors.push({ filename: ann.filename, error: 'Annotated file has no matching base chart' })
    }
  }

  const groupMap = new Map<string, ChartGroup>()
  for (const base of bases) {
    const key = `${base.date}_${base.symbol}`
    if (!groupMap.has(key))
      groupMap.set(key, { key, date: base.date, symbol: base.symbol, charts: [] })
    groupMap.get(key)!.charts.push({ base, ann: annotatedByKey.get(base.baseKey) })
  }
  const groups = Array.from(groupMap.values())

  // Dry-run connects too: it reads tags and open trades, it just never writes.
  const payload = await getPayload({ config })

  if (opts.init) {
    await writeTemplates(opts, groups, payload)
    await payload.destroy?.()
    process.exit(0)
  }

  const tags = await loadTags(payload)

  console.log(
    `Found ${images.length} images → ${bases.length} charts in ${groups.length} ticker-day(s), ${errors.length} problem(s)\n`,
  )

  let importedCharts = 0
  let tradeWrites = 0
  const processedFiles: string[] = []

  for (const group of groups) {
    const label = `${group.symbol} ${group.date}`
    const mdPath = daySidecarPath(opts.dir, group.date, group.symbol)
    console.log(
      `• ${label}: ${group.charts.map((c) => c.base.timeframe + (c.ann ? '+an' : '')).join(', ')}`,
    )

    try {
      // Validate everything before the first write, so a typo can't leave half a day behind.
      const legacy = group.charts
        .map((c) => legacySidecarPath(path.join(opts.dir, c.base.filename)))
        .filter((p) => existsSync(p))
      if (legacy.length) {
        throw new Error(
          `${legacy.map((p) => path.basename(p)).join(', ')} is no longer read — move its content into ${path.basename(mdPath)} (per-chart text under "# <timeframe>")`,
        )
      }

      const sidecar = await readDaySidecar(
        mdPath,
        group.charts.map((c) => c.base.timeframe),
      )
      if (!sidecar) console.log(`    ⚠ no ${path.basename(mdPath)} — charts only, AI/blank notes`)

      const charts = group.charts.map((c) => {
        const fields = fieldsFor(sidecar, c.base.timeframe)
        return { ...c, fields, tagIds: resolveSidecarTags(tags, fields.tags) }
      })

      const actions = sidecar?.trades ?? []
      if (!actions.length) console.log(`    ⚠ no trades — charts only`)
      const { steps, open } = await planDay(payload, group.symbol, actions)
      for (const step of steps) console.log(`    → ${describeStep(group.symbol, step)}`)
      const defaultRole = defaultChartRole(steps)

      if (opts.dryRun) {
        for (const c of charts) {
          const tagNames = c.fields.tags.map((n) => tags.get(n.toLowerCase())!.name)
          const blanks = NOTE_KEYS.filter((k) => !c.fields.notes[k])
          console.log(
            `    ${c.base.timeframe}: role ${c.fields.chartRole ?? defaultRole}, tags [${tagNames.join(', ')}]${
              opts.useAi && blanks.length ? `, AI would fill ${blanks.join('/')}` : ''
            }`,
          )
        }
        commitDay(group.symbol, open)
        continue
      }

      const tickerId = await findOrCreateTicker(payload, group.symbol)
      const chartIds: number[] = []

      for (const c of charts) {
        const imagePath = path.join(opts.dir, c.base.filename)

        let ai: ChartFields | null = null
        const missing = {
          setupEntry: !c.fields.notes.setupEntry,
          trend: !c.fields.notes.trend,
          fundamentals: !c.fields.notes.fundamentals,
          other: !c.fields.notes.other,
        }
        if (opts.useAi && Object.values(missing).some(Boolean)) {
          const buffer = await fs.readFile(imagePath)
          ai = await aiPrefill(
            buffer,
            path.extname(imagePath).toLowerCase(),
            c.base.symbol,
            c.base.timeframe,
            Array.from(tags.values()).map((t) => t.name),
            missing,
          )
        }

        const notes = mergeNotes(c.fields.notes, ai)
        const aiTagIds = await resolveAiTags(payload, tags, ai?.tags ?? [], opts.createNewTags)
        const tagIds = Array.from(new Set([...c.tagIds, ...aiTagIds]))

        const alt = `${c.base.symbol} ${c.base.timeframe} ${c.base.date}`
        const imageId = await uploadMedia(payload, imagePath, alt, c.base.date)
        let annotatedImageId: number | undefined
        if (c.ann) {
          annotatedImageId = await uploadMedia(
            payload,
            path.join(opts.dir, c.ann.filename),
            `${alt} (annotated)`,
            c.base.date,
          )
        }

        const chart = await payload.create({
          collection: 'charts',
          data: {
            image: imageId,
            ticker: tickerId,
            timestamp: atTradeTime(c.base.date),
            timeframe: c.base.timeframe,
            ...(annotatedImageId ? { annotatedImage: annotatedImageId } : {}),
            ...(tagIds.length ? { tags: tagIds } : {}),
            notes: {
              setupEntry: notes.setupEntry || '',
              trend: notes.trend || '',
              fundamentals: notes.fundamentals || '',
              other: notes.other || '',
              tradeStory: { chartRole: c.fields.chartRole ?? defaultRole },
            },
          },
        })
        chartIds.push(chart.id as number)
        importedCharts++
        console.log(`    ✓ chart #${chart.id} (${c.base.timeframe})`)

        processedFiles.push(c.base.filename)
        if (c.ann) processedFiles.push(c.ann.filename)
      }
      if (sidecar) processedFiles.push(path.basename(mdPath))

      if (steps.length) {
        try {
          const done = await applyDay(payload, group.symbol, group.date, steps, chartIds)
          tradeWrites += done.length
          for (const line of done) console.log(`    ✓ ${line}`)
          commitDay(group.symbol, open)
        } catch (err) {
          // Unknown how much landed — re-read this ticker's open trades from the DB next time.
          ledger.delete(group.symbol)
          // Charts are already in; say exactly what's missing so it can be fixed in the admin.
          throw new Error(
            `charts #${chartIds.join(', #')} imported, but: ${(err as Error).message}`,
          )
        }
      }
    } catch (err) {
      console.error(`    ✗ ${(err as Error).message}`)
      errors.push({ filename: label, error: (err as Error).message })
    }
  }

  // Optionally move processed files aside.
  if (opts.move && !opts.dryRun && processedFiles.length) {
    const doneDir = path.join(opts.dir, 'processed')
    await fs.mkdir(doneDir, { recursive: true })
    for (const f of processedFiles) {
      await fs.rename(path.join(opts.dir, f), path.join(doneDir, f)).catch(() => {})
    }
    console.log(`\nMoved ${processedFiles.length} file(s) to ${doneDir}`)
  }

  if (tradeWrites) await refreshServerStats()

  console.log(
    `\n———\n${opts.dryRun ? 'Dry run — nothing written.' : `Done. Imported ${importedCharts}/${bases.length} charts, ${tradeWrites} trade write(s).`}`,
  )
  if (errors.length) {
    console.log(`\nProblems (${errors.length}):`)
    for (const e of errors) console.log(`  - ${e.filename}: ${e.error}`)
  }

  // The Charts afterChange hook updates ticker stats + keyboardNavId on a 100ms timer;
  // give the last one a moment before tearing down the connection.
  if (importedCharts) await new Promise((r) => setTimeout(r, 1500))

  await payload.destroy?.()
  process.exit(errors.length ? 1 : 0)
}

// Top-level await is required: `payload run` calls process.exit(0) as soon as this
// module finishes loading, so a detached promise would be killed at the first await.
try {
  await run()
} catch (err) {
  console.error(err)
  process.exit(1)
}
