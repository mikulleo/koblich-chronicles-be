/**
 * Generate a private, self-contained HTML export of Trading Gym Mindset data.
 *
 * Safety:
 * - The production connection is forced into PostgreSQL read-only mode before
 *   Payload is initialized.
 * - Auth secrets are never selected. Email is selected only to support an
 *   explicit single-user export and is never rendered in the HTML report.
 * - Output has no remote assets/scripts and is marked noindex.
 *
 * Run from the backend directory:
 *   node --env-file=.env.local --import=tsx src/scripts/generateMindsetReport.ts
 */

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import pg from 'pg'

import type {
  DisciplineLog,
  DisciplineRule,
  MentalCheckIn,
  MindsetEvaluation,
  MindsetJournal,
} from '../payload-types'

type MindsetData = {
  checkIns: MentalCheckIn[]
  rules: DisciplineRule[]
  logs: DisciplineLog[]
  evaluations: MindsetEvaluation[]
  journals: MindsetJournal[]
}

type UserReport = MindsetData & {
  id: string
  name: string
  periodLabel: string
}

type CountMap = Record<string, number>

type NamedUser = {
  id: number
  name: string | null
  email: string
  country: string | null
  preferences: {
    defaultTimeframe: string | null
    defaultChartView: string | null
    targetPositionSize: number | null
  }
  createdAt: string
  updatedAt: string
}
type DatabaseRow = Record<string, unknown>

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const projectRoot = path.resolve(__dirname, '../..')

const forceReadOnlyDatabase = () => {
  const raw = process.env.DATABASE_URI
  if (!raw) throw new Error('DATABASE_URI is required')

  const uri = new URL(raw)
  uri.searchParams.set('options', '-c default_transaction_read_only=on')
  process.env.DATABASE_URI = uri.toString()
}

const idOf = (value: unknown): string => {
  if (value && typeof value === 'object' && 'id' in value) {
    return String((value as { id: unknown }).id)
  }
  return String(value ?? '')
}

const escapeHTML = (value: unknown): string =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')

const safeJSON = (value: unknown): string =>
  JSON.stringify(value, null, 2).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')

const words = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return 'Not provided'
  return String(value)
    .replaceAll('_', ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\bfomo\b/gi, 'FOMO')
    .replace(/\bai\b/gi, 'AI')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

const asArray = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value
  if (value === null || value === undefined || value === '') return []
  return [value]
}

const isPresent = (value: unknown): boolean =>
  value !== null && value !== undefined && value !== ''

const formatDate = (value: unknown, includeTime = false): string => {
  if (!value) return 'Not recorded'
  const parsed = new Date(String(value))
  if (Number.isNaN(parsed.getTime())) return String(value)
  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    ...(includeTime ? { timeStyle: 'short' as const } : {}),
    timeZone: 'UTC',
  }).format(parsed)
}

const formatNumber = (value: number, digits = 1): string =>
  new Intl.NumberFormat('en-GB', { maximumFractionDigits: digits }).format(value)

const percentage = (part: number, total: number): number | null =>
  total > 0 ? Math.round((part / total) * 100) : null

const average = (values: Array<number | null | undefined>): number | null => {
  const clean = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  return clean.length ? clean.reduce((sum, value) => sum + value, 0) / clean.length : null
}

const increment = (counts: CountMap, key: unknown) => {
  if (!isPresent(key)) return
  const normalized = String(key)
  counts[normalized] = (counts[normalized] ?? 0) + 1
}

const recordMeta = (record: { id: unknown; createdAt?: string; updatedAt?: string }): string => `
  <span class="record-meta">Record ${escapeHTML(record.id)}${record.createdAt ? ` · created ${escapeHTML(formatDate(record.createdAt, true))}` : ''}${record.updatedAt ? ` · updated ${escapeHTML(formatDate(record.updatedAt, true))}` : ''}</span>`

const owner = (name: string): string =>
  `<span class="owner"><span>User</span>${escapeHTML(name)}</span>`

const badge = (label: unknown, tone = ''): string =>
  `<span class="badge ${tone}">${escapeHTML(words(label))}</span>`

const chips = (values: unknown, empty = 'None recorded'): string => {
  const items = asArray(values)
  if (!items.length) return `<span class="empty-inline">${escapeHTML(empty)}</span>`
  return `<div class="chips">${items.map((item) => badge(item)).join('')}</div>`
}

const textBlock = (label: string, value: unknown): string => `
  <div class="text-block">
    <h5>${escapeHTML(label)}</h5>
    <p class="preserve ${isPresent(value) ? '' : 'empty'}">${escapeHTML(isPresent(value) ? value : 'Not provided')}</p>
  </div>`

const keyValues = (values: Record<string, unknown> | null | undefined, suffix = ''): string => {
  const entries = Object.entries(values ?? {})
  if (!entries.length) return '<p class="empty">No values recorded.</p>'
  return `<dl class="key-values">${entries
    .map(([key, value]) => {
      const rendered = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : isPresent(value) ? `${value}${suffix}` : 'Not provided'
      const tone = value === true ? 'bad' : value === false ? 'good' : ''
      return `<div><dt>${escapeHTML(words(key))}</dt><dd class="${tone}">${escapeHTML(rendered)}</dd></div>`
    })
    .join('')}</dl>`
}

const renderGenericValue = (value: unknown): string => {
  const items = asArray(value)
  if (!items.length) return '<p class="empty">None recorded.</p>'

  if (items.every((item) => typeof item === 'string' || typeof item === 'number')) {
    return `<ul class="narrative-list">${items.map((item) => `<li>${escapeHTML(item)}</li>`).join('')}</ul>`
  }

  return `<div class="object-list">${items
    .map((item) => {
      if (item && typeof item === 'object') {
        const object = item as Record<string, unknown>
        if ('code' in object || 'evidence' in object) {
          return `<div class="evidence"><strong>${escapeHTML(words(object.code))}</strong><span>${escapeHTML(object.evidence ?? 'No evidence text')}</span></div>`
        }
        return `<pre>${escapeHTML(safeJSON(object))}</pre>`
      }
      return `<p>${escapeHTML(item)}</p>`
    })
    .join('')}</div>`
}

const metricCard = (label: string, value: string | number, note: string): string => `
  <div class="metric-card">
    <span>${escapeHTML(label)}</span>
    <strong>${escapeHTML(value)}</strong>
    <small>${escapeHTML(note)}</small>
  </div>`

const barRows = (counts: CountMap, emptyMessage: string): string => {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1])
  if (!entries.length) return `<p class="empty">${escapeHTML(emptyMessage)}</p>`
  const max = Math.max(...entries.map(([, count]) => count), 1)
  return `<div class="bar-chart">${entries
    .map(
      ([label, count]) => `<div class="bar-row">
        <span>${escapeHTML(words(label))}</span>
        <div class="bar-track"><i style="width:${Math.max(4, (count / max) * 100)}%"></i></div>
        <strong>${count}</strong>
      </div>`,
    )
    .join('')}</div>`
}

const sparkline = (values: number[], min: number, max: number, label: string): string => {
  if (!values.length) return '<p class="empty">No trend data yet.</p>'
  const width = 420
  const height = 100
  const padding = 10
  const span = max - min || 1
  const points = values
    .map((value, index) => {
      const x = values.length === 1 ? width / 2 : padding + (index / (values.length - 1)) * (width - padding * 2)
      const y = height - padding - ((value - min) / span) * (height - padding * 2)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHTML(label)}">
    <line x1="${padding}" y1="${height - padding}" x2="${width - padding}" y2="${height - padding}" />
    <polyline points="${points}" />
    ${values
      .map((value, index) => {
        const [x, y] = points.split(' ')[index]!.split(',')
        return `<circle cx="${x}" cy="${y}" r="3"><title>${escapeHTML(value)}</title></circle>`
      })
      .join('')}
  </svg>`
}

const ruleTitle = (rule: DisciplineLog['entries'] extends Array<infer T> | null | undefined ? T : never, rules: Map<string, DisciplineRule>): string => {
  const linked = typeof rule.rule === 'object' ? rule.rule : rules.get(idOf(rule.rule))
  if (linked && 'title' in linked && linked.title) return linked.title
  return `Unavailable rule #${idOf(rule.rule)}`
}

const computeStats = (data: MindsetData) => {
  const entries = data.logs.flatMap((log) => log.entries ?? [])
  const respected = entries.filter((entry) => entry.status === 'respected').length
  const violated = entries.filter((entry) => entry.status === 'violated').length
  const completedEvaluations = data.evaluations.filter((item) => item.status === 'completed')
  const evaluationScores = completedEvaluations.map((item) => item.aiAnalysis?.overallScore)
  const preCompleted = data.checkIns.filter((item) => item.preMarket?.completedAt).length
  const postCompleted = data.checkIns.filter((item) => item.postMarket?.completedAt).length
  const allDates = [
    ...data.checkIns.map((item) => item.date),
    ...data.logs.map((item) => item.date),
    ...data.evaluations.map((item) => item.date),
    ...data.journals.map((item) => item.date),
  ].filter(Boolean).sort()

  return {
    entries,
    respected,
    violated,
    compliance: percentage(respected, entries.length),
    completedEvaluations,
    averageScore: average(evaluationScores),
    preCompleted,
    postCompleted,
    completeCheckIns: data.checkIns.filter((item) => item.preMarket?.completedAt && item.postMarket?.completedAt).length,
    firstDate: allDates[0],
    lastDate: allDates.at(-1),
  }
}

const renderRules = (report: UserReport): string => {
  const rulesById = new Map(report.rules.map((rule) => [String(rule.id), rule]))
  const allEntries = report.logs.flatMap((log) =>
    (log.entries ?? []).map((entry) => ({ entry, log })),
  )

  const ruleCards = report.rules.length
    ? report.rules
        .slice()
        .sort((a, b) => Number(Boolean(b.isActive)) - Number(Boolean(a.isActive)) || a.title.localeCompare(b.title))
        .map((rule) => {
          const matching = allEntries.filter(({ entry }) => idOf(entry.rule) === String(rule.id))
          const respected = matching.filter(({ entry }) => entry.status === 'respected').length
          const violated = matching.filter(({ entry }) => entry.status === 'violated').length
          const rate = percentage(respected, matching.length)
          return `<article class="rule-card">
            <div class="card-heading">
              <div><h4>${escapeHTML(rule.title)}</h4>${owner(report.name)}</div>
              ${badge(rule.isActive ? 'Active' : 'Inactive', rule.isActive ? 'good' : 'muted')}
            </div>
            <p class="preserve ${rule.description ? '' : 'empty'}">${escapeHTML(rule.description || 'No description provided.')}</p>
            <div class="rule-foot">
              ${badge(rule.category)}
              <span>${matching.length} logged · ${respected} respected · ${violated} violated${rate === null ? '' : ` · ${rate}%`}</span>
            </div>
            ${recordMeta(rule)}
          </article>`
        })
        .join('')
    : '<p class="empty">No discipline rules have been set up.</p>'

  const dailyLogs = report.logs.length
    ? report.logs
        .slice()
        .sort((a, b) => b.date.localeCompare(a.date))
        .map((log) => {
          const entries = log.entries ?? []
          const respected = entries.filter((entry) => entry.status === 'respected').length
          const violated = entries.filter((entry) => entry.status === 'violated').length
          const rate = percentage(respected, entries.length)
          return `<details class="record" open>
            <summary>
              <span><strong>${escapeHTML(formatDate(log.date))}</strong>${owner(report.name)}</span>
              <span class="summary-side">${rate === null ? 'No entries' : `${rate}% compliance`} ${badge(violated ? `${violated} violated` : 'All respected', violated ? 'bad' : 'good')}</span>
            </summary>
            <div class="record-body">
              ${entries.length
                ? `<div class="compliance-entries">${entries
                    .map(
                      (entry) => `<div class="compliance-entry ${entry.status}">
                        <div class="entry-status">${badge(entry.status, entry.status === 'respected' ? 'good' : 'bad')}</div>
                        <div>
                          <h5>${escapeHTML(ruleTitle(entry, rulesById))}</h5>
                          ${textBlock('Notes', entry.notes)}
                          ${entry.status === 'violated' ? `<p class="mental-state">Mental state: <strong>${escapeHTML(words(entry.mentalStateAtViolation))}</strong></p>` : ''}
                        </div>
                      </div>`,
                    )
                    .join('')}</div>`
                : '<p class="empty">No rule outcomes were recorded for this day.</p>'}
              ${recordMeta(log)}
            </div>
          </details>`
        })
        .join('')
    : '<p class="empty">No daily rule-following logs have been recorded.</p>'

  return `<section class="content-section" id="rules-${escapeHTML(report.id)}">
    <div class="section-heading"><div><span class="eyebrow">Discipline</span><h3>Rules set up</h3></div><span>${report.rules.length} rules</span></div>
    <div class="rule-grid">${ruleCards}</div>
    <div class="subheading"><h4>Rules followed or not</h4><span>${report.logs.length} logged days</span></div>
    <div class="records">${dailyLogs}</div>
  </section>`
}

const renderCheckIns = (report: UserReport): string => {
  const records = report.checkIns.length
    ? report.checkIns
        .slice()
        .sort((a, b) => b.date.localeCompare(a.date))
        .map((checkIn) => {
          const pre = checkIn.preMarket
          const post = checkIn.postMarket
          const behaviors = post?.behaviors ?? {}
          const reflections = post?.reflections
          return `<details class="record" open>
            <summary>
              <span><strong>${escapeHTML(formatDate(checkIn.date))}</strong>${owner(report.name)}</span>
              <span class="summary-side">${badge(pre?.completedAt ? 'Pre complete' : 'Pre incomplete', pre?.completedAt ? 'good' : 'muted')}${badge(post?.completedAt ? 'Post complete' : 'Post incomplete', post?.completedAt ? 'good' : 'muted')}</span>
            </summary>
            <div class="record-body">
              <div class="two-column">
                <div class="stage-card">
                  <div class="stage-title"><h4>Pre-market check-in</h4><span>${escapeHTML(formatDate(pre?.completedAt, true))}</span></div>
                  <h5>Ratings (1–5)</h5>
                  ${keyValues(pre?.ratings as Record<string, unknown> | undefined)}
                  <h5>Context flags</h5>${chips(pre?.contextFlags)}
                  <h5>Intentions</h5>${chips(pre?.intentions)}
                  <h5>Biggest risk</h5>${chips(pre?.biggestRisk)}
                </div>
                <div class="stage-card">
                  <div class="stage-title"><h4>Post-market review</h4><span>${escapeHTML(formatDate(post?.completedAt, true))}</span></div>
                  <h5>Ratings (1–5)</h5>
                  ${keyValues(post?.ratings as Record<string, unknown> | undefined)}
                  <h5>Behaviours</h5>
                  ${keyValues(behaviors as Record<string, unknown>)}
                  <h5>Actual traps</h5>${chips(post?.actualTraps)}
                </div>
              </div>
              <div class="reflection-grid">
                ${textBlock('What went well', reflections?.whatWentWell)}
                ${textBlock('What went poorly', reflections?.whatWentPoorly)}
                ${textBlock('Lessons learned', reflections?.lessonsLearned)}
                ${textBlock('Tomorrow’s focus', reflections?.tomorrowFocus)}
                ${textBlock('Emotional highlight', reflections?.emotionalHighlight)}
              </div>
              <div class="analysis-card">
                <h4>Computed analysis</h4>
                ${keyValues({
                  stateConsistency: checkIn.analysis?.stateConsistency,
                  intentionAdherence: isPresent(checkIn.analysis?.intentionAdherence) ? `${checkIn.analysis?.intentionAdherence}%` : null,
                  riskPredictionAccuracy: checkIn.analysis?.riskPredictionAccuracy,
                })}
                <h5>Emotional drift</h5>${renderGenericValue(checkIn.analysis?.emotionalDrift)}
              </div>
              ${recordMeta(checkIn)}
            </div>
          </details>`
        })
        .join('')
    : '<p class="empty">No mental check-ins have been recorded.</p>'

  return `<section class="content-section" id="check-ins-${escapeHTML(report.id)}">
    <div class="section-heading"><div><span class="eyebrow">Daily practice</span><h3>Mental check-ins</h3></div><span>${report.checkIns.length} days</span></div>
    <div class="records">${records}</div>
  </section>`
}

const renderEvaluations = (report: UserReport): string => {
  const records = report.evaluations.length
    ? report.evaluations
        .slice()
        .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
        .map((evaluation) => {
          const ai = evaluation.aiAnalysis
          const deterministic = evaluation.deterministicAnalysis
          return `<details class="record ai-record" open>
            <summary>
              <span><strong>${escapeHTML(formatDate(evaluation.date))}</strong>${owner(report.name)}</span>
              <span class="summary-side">${badge(evaluation.evaluationType)}${badge(evaluation.status, evaluation.status === 'completed' ? 'good' : evaluation.status === 'failed' ? 'bad' : 'muted')}${isPresent(ai?.overallScore) ? `<span class="score">${ai?.overallScore}/10</span>` : ''}</span>
            </summary>
            <div class="record-body">
              ${evaluation.errorMessage ? `<div class="alert bad"><strong>Evaluation error</strong><p>${escapeHTML(evaluation.errorMessage)}</p></div>` : ''}
              ${textBlock('AI coaching feedback', ai?.coachingFeedback)}
              <div class="two-column ai-columns">
                <div class="ai-group"><h4>Patterns identified</h4>${renderGenericValue(ai?.patternsIdentified)}</div>
                <div class="ai-group"><h4>Pattern evidence</h4>${renderGenericValue(ai?.patternTags)}</div>
                <div class="ai-group"><h4>Actionable insights</h4>${renderGenericValue(ai?.actionableInsights)}</div>
                <div class="ai-group risk"><h4>Risk alerts</h4>${renderGenericValue(ai?.riskAlerts)}</div>
                <div class="ai-group strength"><h4>Strengths highlighted</h4>${renderGenericValue(ai?.strengthsHighlighted)}</div>
                <div class="ai-group focus"><h4>Focus for tomorrow</h4><p class="preserve ${ai?.focusForTomorrow ? '' : 'empty'}">${escapeHTML(ai?.focusForTomorrow || 'Not provided')}</p></div>
              </div>
              <div class="analysis-card">
                <h4>Deterministic analysis snapshot</h4>
                ${keyValues({
                  stateConsistency: deterministic?.stateConsistency,
                  intentionAdherence: isPresent(deterministic?.intentionAdherence) ? `${deterministic?.intentionAdherence}%` : null,
                  riskPredictionAccuracy: deterministic?.riskPredictionAccuracy,
                })}
                <h5>Emotional drift</h5>${renderGenericValue(deterministic?.emotionalDrift)}
              </div>
              <details class="technical">
                <summary>Technical evaluation details</summary>
                ${keyValues({
                  checkInId: evaluation.inputSnapshot?.checkInId,
                  disciplineLogId: evaluation.inputSnapshot?.disciplineLogId,
                  dataHash: evaluation.inputSnapshot?.dataHash,
                  inputTokens: evaluation.tokenUsage?.inputTokens,
                  outputTokens: evaluation.tokenUsage?.outputTokens,
                  estimatedCostUsd: evaluation.tokenUsage?.estimatedCost,
                })}
              </details>
              ${recordMeta(evaluation)}
            </div>
          </details>`
        })
        .join('')
    : '<p class="empty">No AI mindset evaluations have been recorded.</p>'

  return `<section class="content-section" id="evaluations-${escapeHTML(report.id)}">
    <div class="section-heading"><div><span class="eyebrow">Coaching</span><h3>AI evaluations</h3></div><span>${report.evaluations.length} evaluations</span></div>
    <div class="records">${records}</div>
  </section>`
}

const renderJournals = (report: UserReport): string => {
  const records = report.journals.length
    ? report.journals
        .slice()
        .sort((a, b) => b.date.localeCompare(a.date))
        .map((entry) => `<details class="record" open>
          <summary>
            <span><strong>${escapeHTML(entry.title)}</strong>${owner(report.name)}</span>
            <span class="summary-side">${badge(entry.entryType)}<span>${escapeHTML(formatDate(entry.date))}</span></span>
          </summary>
          <div class="record-body">
            <div class="journal-meta"><span>Entry date: <strong>${escapeHTML(formatDate(entry.date))}</strong></span>${entry.linkedDate ? `<span>Linked date: <strong>${escapeHTML(formatDate(entry.linkedDate))}</strong></span>` : ''}</div>
            ${(entry.guidedPrompts ?? []).length
              ? `<div class="prompt-list">${(entry.guidedPrompts ?? [])
                  .map((prompt) => `<div class="prompt"><h5>${escapeHTML(prompt.prompt || 'Guided prompt')}</h5><p class="preserve ${prompt.response ? '' : 'empty'}">${escapeHTML(prompt.response || 'No response provided.')}</p></div>`)
                  .join('')}</div>`
              : '<p class="empty">No guided prompts stored.</p>'}
            ${textBlock('Free-form journal content', entry.freeContent)}
            <h5>Linked emotional traps</h5>${chips(entry.linkedTraps)}
            ${recordMeta(entry)}
          </div>
        </details>`)
        .join('')
    : '<p class="empty">No journal entries have been recorded.</p>'

  return `<section class="content-section" id="journal-${escapeHTML(report.id)}">
    <div class="section-heading"><div><span class="eyebrow">Reflection</span><h3>Mindset journal</h3></div><span>${report.journals.length} entries</span></div>
    <div class="records">${records}</div>
  </section>`
}

const renderUserOverview = (report: UserReport, privatePageHref?: string): string => {
  const stats = computeStats(report)
  const trapCounts: CountMap = {}
  const mentalStateCounts: CountMap = {}
  const ruleCounts: CountMap = { respected: stats.respected, violated: stats.violated }
  for (const checkIn of report.checkIns) {
    for (const trap of checkIn.postMarket?.actualTraps ?? []) increment(trapCounts, trap)
  }
  for (const log of report.logs) {
    for (const entry of log.entries ?? []) {
      if (entry.status === 'violated') increment(mentalStateCounts, entry.mentalStateAtViolation)
    }
  }

  const checkInRatings = {
    focus: average(report.checkIns.map((item) => item.preMarket?.ratings?.focus)),
    patience: average(report.checkIns.map((item) => item.preMarket?.ratings?.patience)),
    confidence: average(report.checkIns.map((item) => item.preMarket?.ratings?.confidence)),
    calmness: average(report.checkIns.map((item) => item.preMarket?.ratings?.calmness)),
    planAdherence: average(report.checkIns.map((item) => item.postMarket?.ratings?.planAdherence)),
    emotionalStability: average(report.checkIns.map((item) => item.postMarket?.ratings?.emotionalStability)),
    selectivity: average(report.checkIns.map((item) => item.postMarket?.ratings?.selectivity)),
  }

  const ratingsMarkup = Object.entries(checkInRatings)
    .map(([label, value]) => `<div class="rating-row"><span>${escapeHTML(words(label))}</span><div><i style="width:${value === null ? 0 : (value / 5) * 100}%"></i></div><strong>${value === null ? '—' : formatNumber(value)}</strong></div>`)
    .join('')

  const complianceValues = report.logs
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((log) => log.summary?.complianceRate ?? percentage((log.entries ?? []).filter((entry) => entry.status === 'respected').length, (log.entries ?? []).length) ?? 0)
  const scoreValues = report.evaluations
    .filter((item) => typeof item.aiAnalysis?.overallScore === 'number')
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((item) => item.aiAnalysis!.overallScore!)

  return `<section class="user-overview">
    <div class="user-title">
      <div><span class="eyebrow">Personal mindset report</span><h2>${escapeHTML(report.name)}</h2><p>${stats.firstDate ? `${escapeHTML(formatDate(stats.firstDate))} – ${escapeHTML(formatDate(stats.lastDate))}` : 'No dated activity'} · ${escapeHTML(report.periodLabel)}</p></div>
      <div class="user-actions">${privatePageHref ? `<a class="button secondary" href="${escapeHTML(privatePageHref)}">Open private user page</a>` : ''}<button class="button" type="button" onclick="window.print()">Print / save PDF</button></div>
    </div>
    <div class="metrics">
      ${metricCard('Check-in days', report.checkIns.length, `${stats.completeCheckIns} fully complete`)}
      ${metricCard('Rule compliance', stats.compliance === null ? '—' : `${stats.compliance}%`, `${stats.respected} respected · ${stats.violated} violated`)}
      ${metricCard('Rules set up', report.rules.length, `${report.rules.filter((rule) => rule.isActive).length} active`)}
      ${metricCard('AI score', stats.averageScore === null ? '—' : `${formatNumber(stats.averageScore)}/10`, `${stats.completedEvaluations.length} completed evaluations`)}
      ${metricCard('Journal entries', report.journals.length, 'full responses below')}
    </div>
    <div class="insight-grid">
      <article class="insight"><div class="insight-heading"><h3>Rule outcomes</h3><span>${stats.entries.length} entries</span></div>${barRows(ruleCounts, 'No rule outcomes yet.')}</article>
      <article class="insight"><div class="insight-heading"><h3>Average check-in ratings</h3><span>out of 5</span></div><div class="rating-chart">${ratingsMarkup}</div></article>
      <article class="insight"><div class="insight-heading"><h3>Emotional traps</h3><span>post-market</span></div>${barRows(trapCounts, 'No actual traps recorded.')}</article>
      <article class="insight"><div class="insight-heading"><h3>Violation mental states</h3><span>rule logs</span></div>${barRows(mentalStateCounts, 'No violation states recorded.')}</article>
      <article class="insight wide"><div class="insight-heading"><h3>Compliance trend</h3><span>oldest → newest</span></div>${sparkline(complianceValues, 0, 100, 'Daily rule compliance trend')}</article>
      <article class="insight wide"><div class="insight-heading"><h3>AI score trend</h3><span>oldest → newest</span></div>${sparkline(scoreValues, 1, 10, 'AI evaluation score trend')}</article>
    </div>
  </section>`
}

const renderUserReport = (report: UserReport, privatePageHref?: string): string => `
  <article class="person" data-person-name="${escapeHTML(report.name.toLowerCase())}">
    ${renderUserOverview(report, privatePageHref)}
    ${renderCheckIns(report)}
    ${renderRules(report)}
    ${renderEvaluations(report)}
    ${renderJournals(report)}
  </article>`

const globalStyles = `
  :root {
    --ink: #14221d;
    --muted: #69756f;
    --line: #dce3de;
    --paper: #f4f2eb;
    --card: #fffefa;
    --navy: #092d36;
    --green: #187451;
    --green-soft: #e2f2e9;
    --red: #ad3b36;
    --red-soft: #f8e4e1;
    --gold: #c8952f;
    --shadow: 0 12px 36px rgba(9, 45, 54, .08);
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body { margin: 0; background: var(--paper); color: var(--ink); font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; line-height: 1.55; }
  button, input { font: inherit; }
  a { color: inherit; }
  .report-shell { max-width: 1480px; margin: 0 auto; padding: 28px; }
  .hero { overflow: hidden; position: relative; color: white; background: var(--navy); border-radius: 26px; padding: 46px; margin-bottom: 28px; box-shadow: var(--shadow); }
  .hero::after { content: ""; position: absolute; width: 340px; height: 340px; right: -70px; top: -190px; border: 70px solid rgba(255,255,255,.06); border-radius: 50%; }
  .hero h1 { margin: 7px 0 10px; max-width: 780px; font-family: Georgia, serif; font-size: clamp(2.2rem, 5vw, 4.6rem); line-height: .98; letter-spacing: -.04em; }
  .hero p { max-width: 820px; margin: 0; color: #cfe0db; font-size: 1.05rem; }
  .hero-meta { display: flex; flex-wrap: wrap; gap: 12px 24px; margin-top: 28px; color: #e8f0ed; font-size: .9rem; }
  .eyebrow { color: var(--gold); font-size: .74rem; font-weight: 800; letter-spacing: .16em; text-transform: uppercase; }
  .privacy { display: flex; gap: 12px; align-items: flex-start; margin: 0 0 28px; padding: 15px 18px; border: 1px solid #e0c987; border-radius: 14px; background: #fff8de; color: #624f1e; }
  .privacy strong { white-space: nowrap; }
  .global-summary, .user-overview, .content-section { background: var(--card); border: 1px solid rgba(20,34,29,.07); border-radius: 22px; padding: 28px; margin-bottom: 22px; box-shadow: var(--shadow); }
  .global-summary h2, .user-title h2, .section-heading h3 { font-family: Georgia, serif; letter-spacing: -.025em; }
  .global-summary h2 { margin: 0 0 20px; font-size: 2rem; }
  .metrics { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; }
  .metric-card { min-height: 132px; display: flex; flex-direction: column; padding: 17px; background: #f7f8f4; border: 1px solid var(--line); border-radius: 15px; }
  .metric-card > span { color: var(--muted); font-size: .78rem; font-weight: 750; letter-spacing: .04em; text-transform: uppercase; }
  .metric-card strong { margin: auto 0 2px; color: var(--navy); font-family: Georgia, serif; font-size: 2.25rem; line-height: 1; }
  .metric-card small { color: var(--muted); }
  .directory { margin: 28px 0; }
  .directory h2 { font: 1.8rem Georgia, serif; }
  .directory-tools { position: sticky; top: 12px; z-index: 5; display: flex; gap: 10px; padding: 12px; background: rgba(244,242,235,.94); backdrop-filter: blur(12px); border-radius: 14px; }
  .directory-tools input { width: min(440px, 100%); padding: 11px 14px; color: var(--ink); background: white; border: 1px solid var(--line); border-radius: 10px; outline: none; }
  .directory-tools input:focus { border-color: var(--green); box-shadow: 0 0 0 3px rgba(24,116,81,.12); }
  .directory-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 12px; margin-top: 14px; }
  .directory-card { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 16px 18px; text-decoration: none; background: var(--card); border: 1px solid var(--line); border-radius: 14px; }
  .directory-card:hover { border-color: var(--green); transform: translateY(-1px); }
  .directory-card strong { display: block; }
  .directory-card small { color: var(--muted); }
  .directory-card i { color: var(--green); font-style: normal; font-size: 1.3rem; }
  .person { margin-top: 54px; scroll-margin-top: 20px; }
  .person.hidden, .directory-card.hidden { display: none; }
  .user-overview { border-top: 6px solid var(--green); }
  .user-title { display: flex; justify-content: space-between; gap: 24px; align-items: flex-start; margin-bottom: 22px; }
  .user-title h2 { margin: 2px 0 0; font-size: clamp(2.1rem, 5vw, 3.6rem); line-height: 1.05; }
  .user-title p { margin: 8px 0 0; color: var(--muted); }
  .user-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
  .button { cursor: pointer; display: inline-flex; align-items: center; justify-content: center; padding: 10px 15px; color: white; background: var(--green); border: 1px solid var(--green); border-radius: 10px; text-decoration: none; font-weight: 750; }
  .button.secondary { color: var(--green); background: white; }
  .button:hover { filter: brightness(.96); }
  .insight-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-top: 22px; }
  .insight { min-height: 230px; padding: 18px; background: #fbfcf8; border: 1px solid var(--line); border-radius: 15px; }
  .insight.wide { grid-column: span 2; }
  .insight-heading { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; margin-bottom: 15px; }
  .insight-heading h3 { margin: 0; font-size: .97rem; }
  .insight-heading span { color: var(--muted); font-size: .75rem; }
  .bar-chart { display: grid; gap: 10px; }
  .bar-row { display: grid; grid-template-columns: minmax(85px, 1fr) minmax(70px, 2fr) 26px; gap: 9px; align-items: center; font-size: .76rem; }
  .bar-track, .rating-row > div { height: 8px; overflow: hidden; background: #e7ebe7; border-radius: 999px; }
  .bar-track i, .rating-row i { display: block; height: 100%; background: var(--green); border-radius: inherit; }
  .rating-chart { display: grid; gap: 9px; }
  .rating-row { display: grid; grid-template-columns: minmax(100px, 1.4fr) minmax(70px, 2fr) 28px; gap: 8px; align-items: center; font-size: .75rem; }
  .rating-row i { background: var(--gold); }
  .sparkline { width: 100%; height: 130px; overflow: visible; }
  .sparkline line { stroke: var(--line); stroke-width: 1; }
  .sparkline polyline { fill: none; stroke: var(--green); stroke-width: 3; stroke-linejoin: round; stroke-linecap: round; }
  .sparkline circle { fill: var(--card); stroke: var(--green); stroke-width: 2; }
  .section-heading, .subheading { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; padding-bottom: 15px; margin-bottom: 16px; border-bottom: 1px solid var(--line); }
  .section-heading h3 { margin: 0; font-size: 2rem; }
  .section-heading > span, .subheading > span { color: var(--muted); }
  .subheading { margin-top: 28px; }
  .subheading h4 { margin: 0; font: 1.35rem Georgia, serif; }
  .rule-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 12px; }
  .rule-card { padding: 18px; background: #fbfcf8; border: 1px solid var(--line); border-radius: 15px; }
  .rule-card h4 { margin: 0; font-size: 1.05rem; }
  .rule-card > p { min-height: 48px; }
  .card-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
  .rule-foot { display: flex; justify-content: space-between; gap: 10px; align-items: center; margin-top: 16px; color: var(--muted); font-size: .78rem; }
  .records { display: grid; gap: 12px; }
  details.record { background: #fcfdfa; border: 1px solid var(--line); border-radius: 15px; overflow: hidden; }
  details.record > summary { cursor: pointer; display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 16px 18px; list-style: none; background: #f6f8f4; }
  details.record > summary::-webkit-details-marker { display: none; }
  details.record > summary::before { content: "+"; flex: 0 0 auto; width: 22px; height: 22px; display: grid; place-items: center; color: var(--green); background: white; border: 1px solid var(--line); border-radius: 50%; font-weight: 800; }
  details.record[open] > summary::before { content: "−"; }
  details.record > summary > span:first-of-type { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-right: auto; }
  .summary-side { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 7px; color: var(--muted); font-size: .8rem; }
  .record-body { padding: 20px; }
  .owner { display: inline-flex; align-items: center; gap: 5px; color: var(--green); font-size: .7rem; font-weight: 750; }
  .owner span { color: var(--muted); font-weight: 600; }
  .badge { display: inline-flex; padding: 4px 8px; color: #40504a; background: #edf0ed; border-radius: 999px; font-size: .68rem; font-weight: 800; letter-spacing: .02em; white-space: nowrap; }
  .badge.good { color: #0b633f; background: var(--green-soft); }
  .badge.bad { color: #8f2d2a; background: var(--red-soft); }
  .badge.muted { color: #737b77; background: #ebecea; }
  .score { display: inline-grid; place-items: center; min-width: 56px; padding: 6px 9px; color: white; background: var(--navy); border-radius: 9px; font-weight: 850; }
  .two-column { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  .stage-card, .analysis-card, .ai-group { padding: 18px; background: white; border: 1px solid var(--line); border-radius: 14px; }
  .stage-title { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; padding-bottom: 10px; border-bottom: 1px solid var(--line); }
  .stage-title h4, .analysis-card h4, .ai-group h4 { margin: 0; }
  .stage-title span { color: var(--muted); font-size: .75rem; }
  .stage-card > h5, .analysis-card h5, .record-body > h5 { margin: 18px 0 8px; color: var(--muted); font-size: .73rem; letter-spacing: .06em; text-transform: uppercase; }
  .key-values { display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 8px; margin: 0; }
  .key-values > div { padding: 10px; background: #f5f7f3; border-radius: 9px; }
  .key-values dt { color: var(--muted); font-size: .67rem; font-weight: 750; text-transform: uppercase; }
  .key-values dd { margin: 3px 0 0; font-weight: 750; }
  .key-values dd.good { color: var(--green); }
  .key-values dd.bad { color: var(--red); }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .empty-inline, .empty { color: #8a928e; font-style: italic; }
  .reflection-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 14px; }
  .text-block { padding: 15px; background: white; border: 1px solid var(--line); border-radius: 12px; }
  .text-block h5 { margin: 0 0 7px; color: var(--muted); font-size: .72rem; letter-spacing: .05em; text-transform: uppercase; }
  .text-block p { margin: 0; }
  .preserve { white-space: pre-wrap; overflow-wrap: anywhere; }
  .preserve.empty { color: #8a928e; font-style: italic; }
  .analysis-card { margin-top: 14px; background: #f2f7f4; border-color: #cfe0d6; }
  .record-meta { display: block; margin-top: 14px; color: #939b97; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .65rem; }
  .compliance-entries { display: grid; gap: 10px; }
  .compliance-entry { display: grid; grid-template-columns: 100px 1fr; gap: 14px; padding: 14px; background: white; border: 1px solid var(--line); border-left-width: 4px; border-radius: 11px; }
  .compliance-entry.respected { border-left-color: var(--green); }
  .compliance-entry.violated { border-left-color: var(--red); }
  .compliance-entry h5 { margin: 0 0 8px; }
  .compliance-entry .text-block { padding: 0; border: 0; }
  .mental-state { margin: 8px 0 0; color: var(--red); font-size: .82rem; }
  .ai-record { border-left: 4px solid var(--gold) !important; }
  .ai-columns { margin-top: 14px; }
  .ai-group { min-height: 160px; }
  .ai-group.risk { background: #fff8f6; border-color: #f0cbc7; }
  .ai-group.strength { background: #f2f8f4; border-color: #cbe1d3; }
  .ai-group.focus { background: #fff9e9; border-color: #ead8a2; }
  .narrative-list { margin: 10px 0 0; padding-left: 20px; }
  .narrative-list li + li { margin-top: 7px; }
  .object-list { display: grid; gap: 8px; margin-top: 10px; }
  .object-list pre { overflow: auto; margin: 0; padding: 10px; background: #f5f7f3; border-radius: 8px; font-size: .7rem; white-space: pre-wrap; }
  .evidence { display: grid; gap: 3px; padding: 10px; background: #f5f7f3; border-radius: 9px; }
  .evidence strong { color: var(--green); font-size: .74rem; text-transform: uppercase; }
  .evidence span { font-size: .88rem; }
  .alert { padding: 14px; margin-bottom: 14px; border-radius: 11px; }
  .alert.bad { color: #7f2824; background: var(--red-soft); }
  .alert p { margin: 4px 0 0; }
  .technical { margin-top: 14px; padding: 12px; background: #f4f5f3; border-radius: 10px; color: var(--muted); }
  .technical > summary { cursor: pointer; font-size: .78rem; font-weight: 750; }
  .technical .key-values { margin-top: 10px; }
  .journal-meta { display: flex; flex-wrap: wrap; gap: 8px 24px; margin-bottom: 14px; color: var(--muted); font-size: .82rem; }
  .prompt-list { display: grid; gap: 10px; margin-bottom: 12px; }
  .prompt { padding: 15px; background: #f7f8f4; border-radius: 11px; }
  .prompt h5 { margin: 0 0 7px; }
  .prompt p { margin: 0; }
  .footer { padding: 26px 0 40px; color: var(--muted); text-align: center; font-size: .8rem; }
  @media (max-width: 1050px) {
    .metrics { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .insight-grid { grid-template-columns: 1fr 1fr; }
    .insight.wide { grid-column: span 1; }
  }
  @media (max-width: 720px) {
    .report-shell { padding: 12px; }
    .hero, .global-summary, .user-overview, .content-section { padding: 20px; border-radius: 17px; }
    .hero { padding-top: 34px; }
    .privacy { flex-direction: column; gap: 4px; }
    .privacy strong { white-space: normal; }
    .directory-tools { flex-wrap: wrap; }
    .directory-tools input { flex: 1 1 100%; }
    .metrics, .insight-grid, .two-column, .reflection-grid { grid-template-columns: 1fr; }
    .user-title, .section-heading { display: block; }
    .user-actions { justify-content: flex-start; margin-top: 14px; }
    details.record > summary { align-items: flex-start; }
    .summary-side { justify-content: flex-start; }
    .compliance-entry { grid-template-columns: 1fr; }
    .rule-foot { align-items: flex-start; flex-direction: column; }
  }
  @media print {
    @page { margin: 12mm; size: A4; }
    body { background: white; font-size: 9.5pt; }
    .report-shell { max-width: none; padding: 0; }
    .hero { color: var(--ink); background: white; border: 2px solid var(--navy); box-shadow: none; }
    .hero p, .hero-meta { color: var(--muted); }
    .hero::after, .directory, .user-actions, .privacy { display: none !important; }
    .global-summary, .user-overview, .content-section { box-shadow: none; break-inside: avoid; }
    .person { margin-top: 18px; break-before: page; }
    .person:first-of-type { break-before: auto; }
    details.record { break-inside: avoid; }
    details.record > summary::before { display: none; }
    .metric-card { min-height: 100px; }
    .record-body { display: block !important; }
    a { text-decoration: none; }
  }
`

const reportScript = `
  const search = document.querySelector('[data-user-search]');
  if (search) {
    search.addEventListener('input', () => {
      const query = search.value.trim().toLowerCase();
      document.querySelectorAll('[data-person-name]').forEach((item) => item.classList.toggle('hidden', !item.dataset.personName.includes(query)));
      document.querySelectorAll('[data-directory-name]').forEach((item) => item.classList.toggle('hidden', !item.dataset.directoryName.includes(query)));
    });
  }
  document.querySelectorAll('[data-details-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const shouldOpen = button.dataset.detailsAction === 'open';
      document.querySelectorAll('details.record').forEach((item) => item.open = shouldOpen);
    });
  });
`

const htmlDocument = ({
  title,
  heroLabel,
  heroTitle,
  heroDescription,
  generatedAt,
  periodLabel,
  body,
  includeSearch = false,
}: {
  title: string
  heroLabel: string
  heroTitle: string
  heroDescription: string
  generatedAt: string
  periodLabel: string
  body: string
  includeSearch?: boolean
}) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow,noarchive">
  <title>${escapeHTML(title)}</title>
  <style>${globalStyles}</style>
</head>
<body>
  <main class="report-shell">
    <header class="hero">
      <span class="eyebrow">${escapeHTML(heroLabel)}</span>
      <h1>${escapeHTML(heroTitle)}</h1>
      <p>${escapeHTML(heroDescription)}</p>
      <div class="hero-meta"><span>Generated ${escapeHTML(formatDate(generatedAt, true))} UTC</span><span>${escapeHTML(periodLabel)}</span><span>Trading Gym · Mindset</span></div>
    </header>
    <aside class="privacy"><strong>Private & sensitive</strong><span>This export contains personal reflections and AI coaching data. Share only the individual user page with that user; do not publish the all-users report.</span></aside>
    ${includeSearch ? `<div class="directory-tools"><input type="search" data-user-search placeholder="Search users by name…" aria-label="Search users"><button class="button secondary" type="button" data-details-action="open">Expand all</button><button class="button secondary" type="button" data-details-action="close">Collapse all</button></div>` : ''}
    ${body}
    <footer class="footer">Koblich Chronicles · Trading Gym Mindset report · generated from a read-only production export</footer>
  </main>
  <script>${reportScript}</script>
</body>
</html>`

const slugify = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 50) || 'user'

const nullableNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const nullableBoolean = (value: unknown): boolean | null =>
  value === null || value === undefined ? null : Boolean(value)

const isoDate = (value: unknown): string => {
  if (value instanceof Date) return value.toISOString()
  return value ? new Date(String(value)).toISOString() : ''
}

const nullableDate = (value: unknown): string | null => value ? isoDate(value) : null

const groupRows = (rows: DatabaseRow[], parentKey: string, orderKey: string): Map<string, DatabaseRow[]> => {
  const grouped = new Map<string, DatabaseRow[]>()
  for (const row of rows) {
    const parentId = String(row[parentKey] ?? '')
    if (!grouped.has(parentId)) grouped.set(parentId, [])
    grouped.get(parentId)!.push(row)
  }
  for (const group of grouped.values()) {
    group.sort((a, b) => Number(a[orderKey] ?? 0) - Number(b[orderKey] ?? 0))
  }
  return grouped
}

const loadProductionData = async (requestedEmail?: string): Promise<{
  users: NamedUser[]
  checkIns: MentalCheckIn[]
  rules: DisciplineRule[]
  logs: DisciplineLog[]
  evaluations: MindsetEvaluation[]
  journals: MindsetJournal[]
}> => {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URI,
    options: '-c default_transaction_read_only=on',
  })

  await client.connect()
  try {
    const readOnly = await client.query<{ transaction_read_only: string }>('SHOW transaction_read_only')
    if (readOnly.rows[0]?.transaction_read_only !== 'on') {
      throw new Error('Database connection is not read-only; export aborted')
    }

    const query = async (sql: string, params: unknown[] = []): Promise<DatabaseRow[]> =>
      (await client.query(sql, params)).rows
    const userRows = requestedEmail
      ? await query(
          `SELECT id, name, email, country,
             preferences_default_timeframe, preferences_default_chart_view,
             preferences_target_position_size, created_at, updated_at
           FROM users WHERE lower(email) = lower($1) ORDER BY id`,
          [requestedEmail],
        )
      : await query(
          `SELECT id, name, email, country,
             preferences_default_timeframe, preferences_default_chart_view,
             preferences_target_position_size, created_at, updated_at
           FROM users ORDER BY id`,
        )

    if (requestedEmail && userRows.length !== 1) {
      throw new Error(userRows.length === 0
        ? 'No production user matched the requested email'
        : 'More than one production user matched the requested email')
    }

    const filteredUserId = requestedEmail ? Number(userRows[0]!.id) : null
    const userWhere = filteredUserId === null ? '' : ' WHERE user_id = $1'
    const filterParams = filteredUserId === null ? [] : [filteredUserId]
    const [
      checkInRows,
      contextRows,
      intentionRows,
      actualTrapRows,
      ruleRows,
      logRows,
      logEntryRows,
      evaluationRows,
      journalRows,
      promptRows,
      journalTrapRows,
    ] = await Promise.all([
      query(`SELECT * FROM mental_check_ins${userWhere} ORDER BY id`, filterParams),
      filteredUserId === null
        ? query('SELECT * FROM mental_check_ins_pre_market_context_flags ORDER BY parent_id, "order"')
        : query('SELECT child.* FROM mental_check_ins_pre_market_context_flags child JOIN mental_check_ins parent ON parent.id = child.parent_id WHERE parent.user_id = $1 ORDER BY child.parent_id, child."order"', filterParams),
      filteredUserId === null
        ? query('SELECT * FROM mental_check_ins_pre_market_intentions ORDER BY parent_id, "order"')
        : query('SELECT child.* FROM mental_check_ins_pre_market_intentions child JOIN mental_check_ins parent ON parent.id = child.parent_id WHERE parent.user_id = $1 ORDER BY child.parent_id, child."order"', filterParams),
      filteredUserId === null
        ? query('SELECT * FROM mental_check_ins_post_market_actual_traps ORDER BY parent_id, "order"')
        : query('SELECT child.* FROM mental_check_ins_post_market_actual_traps child JOIN mental_check_ins parent ON parent.id = child.parent_id WHERE parent.user_id = $1 ORDER BY child.parent_id, child."order"', filterParams),
      query(`SELECT * FROM discipline_rules${userWhere} ORDER BY id`, filterParams),
      query(`SELECT * FROM discipline_log${userWhere} ORDER BY id`, filterParams),
      filteredUserId === null
        ? query('SELECT * FROM discipline_log_entries ORDER BY _parent_id, _order')
        : query('SELECT child.* FROM discipline_log_entries child JOIN discipline_log parent ON parent.id = child._parent_id WHERE parent.user_id = $1 ORDER BY child._parent_id, child._order', filterParams),
      query(`SELECT * FROM mindset_evaluations${userWhere} ORDER BY id`, filterParams),
      query(`SELECT * FROM mindset_journal${userWhere} ORDER BY id`, filterParams),
      filteredUserId === null
        ? query('SELECT * FROM mindset_journal_guided_prompts ORDER BY _parent_id, _order')
        : query('SELECT child.* FROM mindset_journal_guided_prompts child JOIN mindset_journal parent ON parent.id = child._parent_id WHERE parent.user_id = $1 ORDER BY child._parent_id, child._order', filterParams),
      filteredUserId === null
        ? query('SELECT * FROM mindset_journal_linked_traps ORDER BY parent_id, "order"')
        : query('SELECT child.* FROM mindset_journal_linked_traps child JOIN mindset_journal parent ON parent.id = child.parent_id WHERE parent.user_id = $1 ORDER BY child.parent_id, child."order"', filterParams),
    ])

    const contexts = groupRows(contextRows, 'parent_id', 'order')
    const intentions = groupRows(intentionRows, 'parent_id', 'order')
    const actualTraps = groupRows(actualTrapRows, 'parent_id', 'order')
    const logEntries = groupRows(logEntryRows, '_parent_id', '_order')
    const journalPrompts = groupRows(promptRows, '_parent_id', '_order')
    const journalTraps = groupRows(journalTrapRows, 'parent_id', 'order')

    const users = userRows.map((row) => ({
      id: Number(row.id),
      name: row.name ? String(row.name) : null,
      email: String(row.email ?? ''),
      country: row.country ? String(row.country) : null,
      preferences: {
        defaultTimeframe: row.preferences_default_timeframe ? String(row.preferences_default_timeframe) : null,
        defaultChartView: row.preferences_default_chart_view ? String(row.preferences_default_chart_view) : null,
        targetPositionSize: nullableNumber(row.preferences_target_position_size),
      },
      createdAt: isoDate(row.created_at),
      updatedAt: isoDate(row.updated_at),
    }))

    const checkIns = checkInRows.map((row): MentalCheckIn => ({
      id: Number(row.id),
      user: Number(row.user_id),
      date: isoDate(row.date),
      preMarket: {
        completedAt: nullableDate(row.pre_market_completed_at),
        ratings: {
          focus: nullableNumber(row.pre_market_ratings_focus),
          patience: nullableNumber(row.pre_market_ratings_patience),
          confidence: nullableNumber(row.pre_market_ratings_confidence),
          calmness: nullableNumber(row.pre_market_ratings_calmness),
          urgencyToMakeMoney: nullableNumber(row.pre_market_ratings_urgency_to_make_money),
          fomoLevel: nullableNumber(row.pre_market_ratings_fomo_level),
        },
        contextFlags: (contexts.get(String(row.id)) ?? []).map((item) => String(item.value)) as MentalCheckIn['preMarket'] extends { contextFlags?: infer T } ? T : never,
        intentions: (intentions.get(String(row.id)) ?? []).map((item) => String(item.value)) as MentalCheckIn['preMarket'] extends { intentions?: infer T } ? T : never,
        biggestRisk: row.pre_market_biggest_risk as MentalCheckIn['preMarket'] extends { biggestRisk?: infer T } ? T : never,
      },
      postMarket: {
        completedAt: nullableDate(row.post_market_completed_at),
        ratings: {
          planAdherence: nullableNumber(row.post_market_ratings_plan_adherence),
          emotionalStability: nullableNumber(row.post_market_ratings_emotional_stability),
          selectivity: nullableNumber(row.post_market_ratings_selectivity),
        },
        behaviors: {
          forcedTrades: nullableBoolean(row.post_market_behaviors_forced_trades),
          feltFomo: nullableBoolean(row.post_market_behaviors_felt_fomo),
          reactiveAfterLoss: nullableBoolean(row.post_market_behaviors_reactive_after_loss),
          carelessAfterWin: nullableBoolean(row.post_market_behaviors_careless_after_win),
        },
        reflections: {
          whatWentWell: row.post_market_reflections_what_went_well as string | null,
          whatWentPoorly: row.post_market_reflections_what_went_poorly as string | null,
          lessonsLearned: row.post_market_reflections_lessons_learned as string | null,
          tomorrowFocus: row.post_market_reflections_tomorrow_focus as string | null,
          emotionalHighlight: row.post_market_reflections_emotional_highlight as string | null,
        },
        actualTraps: (actualTraps.get(String(row.id)) ?? []).map((item) => String(item.value)) as NonNullable<MentalCheckIn['postMarket']>['actualTraps'],
      },
      analysis: {
        stateConsistency: nullableNumber(row.analysis_state_consistency),
        intentionAdherence: nullableNumber(row.analysis_intention_adherence),
        riskPredictionAccuracy: row.analysis_risk_prediction_accuracy as NonNullable<MentalCheckIn['analysis']>['riskPredictionAccuracy'],
        emotionalDrift: row.analysis_emotional_drift as NonNullable<MentalCheckIn['analysis']>['emotionalDrift'],
      },
      updatedAt: isoDate(row.updated_at),
      createdAt: isoDate(row.created_at),
    }))

    const rules = ruleRows.map((row): DisciplineRule => ({
      id: Number(row.id),
      user: Number(row.user_id),
      title: String(row.title ?? ''),
      description: row.description as string | null,
      category: row.category as DisciplineRule['category'],
      isActive: nullableBoolean(row.is_active),
      updatedAt: isoDate(row.updated_at),
      createdAt: isoDate(row.created_at),
    }))

    const logs = logRows.map((row): DisciplineLog => ({
      id: Number(row.id),
      user: Number(row.user_id),
      date: isoDate(row.date),
      entries: (logEntries.get(String(row.id)) ?? []).map((item) => ({
        rule: Number(item.rule_id),
        status: item.status as 'respected' | 'violated',
        notes: item.notes as string | null,
        mentalStateAtViolation: item.mental_state_at_violation as NonNullable<NonNullable<DisciplineLog['entries']>[number]>['mentalStateAtViolation'],
        id: item.id as string | null,
      })),
      summary: {
        totalRules: nullableNumber(row.summary_total_rules),
        respected: nullableNumber(row.summary_respected),
        violated: nullableNumber(row.summary_violated),
        complianceRate: nullableNumber(row.summary_compliance_rate),
      },
      updatedAt: isoDate(row.updated_at),
      createdAt: isoDate(row.created_at),
    }))

    const evaluations = evaluationRows.map((row): MindsetEvaluation => ({
      id: Number(row.id),
      user: Number(row.user_id),
      date: isoDate(row.date),
      evaluationType: row.evaluation_type as MindsetEvaluation['evaluationType'],
      inputSnapshot: {
        checkInId: row.input_snapshot_check_in_id as string | null,
        disciplineLogId: row.input_snapshot_discipline_log_id as string | null,
        dataHash: row.input_snapshot_data_hash as string | null,
      },
      deterministicAnalysis: {
        stateConsistency: nullableNumber(row.deterministic_analysis_state_consistency),
        intentionAdherence: nullableNumber(row.deterministic_analysis_intention_adherence),
        riskPredictionAccuracy: row.deterministic_analysis_risk_prediction_accuracy as NonNullable<MindsetEvaluation['deterministicAnalysis']>['riskPredictionAccuracy'],
        emotionalDrift: row.deterministic_analysis_emotional_drift as NonNullable<MindsetEvaluation['deterministicAnalysis']>['emotionalDrift'],
      },
      aiAnalysis: {
        coachingFeedback: row.ai_analysis_coaching_feedback as string | null,
        patternsIdentified: row.ai_analysis_patterns_identified as NonNullable<MindsetEvaluation['aiAnalysis']>['patternsIdentified'],
        patternTags: row.ai_analysis_pattern_tags as NonNullable<MindsetEvaluation['aiAnalysis']>['patternTags'],
        actionableInsights: row.ai_analysis_actionable_insights as NonNullable<MindsetEvaluation['aiAnalysis']>['actionableInsights'],
        riskAlerts: row.ai_analysis_risk_alerts as NonNullable<MindsetEvaluation['aiAnalysis']>['riskAlerts'],
        strengthsHighlighted: row.ai_analysis_strengths_highlighted as NonNullable<MindsetEvaluation['aiAnalysis']>['strengthsHighlighted'],
        focusForTomorrow: row.ai_analysis_focus_for_tomorrow as string | null,
        overallScore: nullableNumber(row.ai_analysis_overall_score),
      },
      tokenUsage: {
        inputTokens: nullableNumber(row.token_usage_input_tokens),
        outputTokens: nullableNumber(row.token_usage_output_tokens),
        estimatedCost: nullableNumber(row.token_usage_estimated_cost),
      },
      status: row.status as MindsetEvaluation['status'],
      errorMessage: row.error_message as string | null,
      updatedAt: isoDate(row.updated_at),
      createdAt: isoDate(row.created_at),
    }))

    const journals = journalRows.map((row): MindsetJournal => ({
      id: Number(row.id),
      user: Number(row.user_id),
      date: isoDate(row.date),
      entryType: row.entry_type as MindsetJournal['entryType'],
      title: String(row.title ?? ''),
      guidedPrompts: (journalPrompts.get(String(row.id)) ?? []).map((item) => ({
        prompt: item.prompt as string | null,
        response: item.response as string | null,
        id: item.id as string | null,
      })),
      freeContent: row.free_content as string | null,
      linkedTraps: (journalTraps.get(String(row.id)) ?? []).map((item) => String(item.value)) as MindsetJournal['linkedTraps'],
      linkedDate: nullableDate(row.linked_date),
      updatedAt: isoDate(row.updated_at),
      createdAt: isoDate(row.created_at),
    }))

    return { users, checkIns, rules, logs, evaluations, journals }
  } finally {
    await client.end()
  }
}

const buildGlobalStats = (reports: UserReport[]) => {
  const data: MindsetData = {
    checkIns: reports.flatMap((report) => report.checkIns),
    rules: reports.flatMap((report) => report.rules),
    logs: reports.flatMap((report) => report.logs),
    evaluations: reports.flatMap((report) => report.evaluations),
    journals: reports.flatMap((report) => report.journals),
  }
  return { data, stats: computeStats(data) }
}

const buildClientDerivedInsightSnapshot = async (report: UserReport) => {
  const frontendModulePath = path.resolve(
    projectRoot,
    '../../koblich-chronicles-fe/src/lib/mental-edge/pattern-insights.ts',
  )
  const {
    buildPatternDays,
    deriveInsights,
    MIN_DAYS_FOR_INSIGHTS,
  } = await import(pathToFileURL(frontendModulePath).href)

  const trends = report.checkIns.map((checkIn) => ({
    date: checkIn.date,
    preMarket: checkIn.preMarket?.ratings ?? {},
    postMarket: checkIn.postMarket?.ratings ?? {},
    behaviors: checkIn.postMarket?.behaviors ?? {},
    stateConsistency: checkIn.analysis?.stateConsistency,
    intentionAdherence: checkIn.analysis?.intentionAdherence,
    riskPredictionAccuracy: checkIn.analysis?.riskPredictionAccuracy ?? null,
    traps: checkIn.postMarket?.actualTraps ?? [],
    contextFlags: checkIn.preMarket?.contextFlags ?? [],
    driftPatterns: checkIn.analysis?.emotionalDrift ?? [],
  }))
  const evaluationsForFrontend = report.evaluations.map((evaluation) => ({
    ...evaluation,
    id: String(evaluation.id),
    user: String(idOf(evaluation.user)),
  }))
  const built = buildPatternDays(evaluationsForFrontend as never, trends as never)
  const insights = deriveInsights(built.days, built.summaries)

  return {
    storedInDatabase: false,
    computedBy: 'koblich-chronicles-fe/src/lib/mental-edge/pattern-insights.ts',
    sectionTitle: 'What you might not know about yourself',
    minimumEvaluatedDays: MIN_DAYS_FOR_INSIGHTS,
    evaluatedDays: built.days.map((day: {
      date: string
      codes: string[]
      score: number | null
      selfReported: Set<string>
      hasCheckIn: boolean
    }) => ({
      ...day,
      selfReported: [...day.selfReported],
    })),
    patternFrequency: built.summaries,
    unmatchedLegacyObservations: built.unmatched,
    displayedInsights: insights,
  }
}

const run = async () => {
  forceReadOnlyDatabase()
  const args = process.argv.slice(2)
  const requestedEmail = args.find((argument) => argument.startsWith('email='))?.slice(6).trim()
  const startDate = args.find((argument) => argument.startsWith('start='))?.slice(6).trim()
  const endDate = args.find((argument) => argument.startsWith('end='))?.slice(4).trim()
  const excludedUserIds = new Set(
    (args.find((argument) => argument.startsWith('exclude='))?.slice(8) ?? '')
      .split(',').map((id) => id.trim()).filter(Boolean),
  )
  const activeOnly = args.includes('activeOnly=true')
  if ([...excludedUserIds].some((id) => !/^\d+$/.test(id))) {
    throw new Error('exclude must contain comma-separated numeric user IDs')
  }
  const datePattern = /^\d{4}-\d{2}-\d{2}$/
  if (startDate && !datePattern.test(startDate)) throw new Error('start must use YYYY-MM-DD')
  if (endDate && !datePattern.test(endDate)) throw new Error('end must use YYYY-MM-DD')
  if (startDate && endDate && startDate > endDate) throw new Error('start must be on or before end')

  const periodLabel = startDate && endDate
    ? `${formatDate(startDate)} – ${formatDate(endDate)}`
    : startDate
      ? `From ${formatDate(startDate)}`
      : endDate
        ? `Through ${formatDate(endDate)}`
        : 'All available production history'
  const inRequestedPeriod = (value: string): boolean => {
    const dateKey = String(value).slice(0, 10)
    if (startDate && dateKey < startDate) return false
    if (endDate && dateKey > endDate) return false
    return true
  }

  console.log('Reading Trading Gym Mindset tables in PostgreSQL read-only mode…')
  const production = await loadProductionData(requestedEmail)
  const { users, rules } = production
  const checkIns = production.checkIns.filter((record) => inRequestedPeriod(record.date))
  const logs = production.logs.filter((record) => inRequestedPeriod(record.date))
  const evaluations = production.evaluations.filter((record) => inRequestedPeriod(record.date))
  const journals = production.journals.filter((record) => inRequestedPeriod(record.date))

  const userNames = new Map(users.map((user) => [String(user.id), user.name?.trim() || `Unnamed user #${user.id}`]))
  const relevantUserIds = new Set<string>(requestedEmail ? users.map((user) => String(user.id)) : [])
  const relevantRecords = activeOnly
    ? [...checkIns, ...logs, ...evaluations, ...journals]
    : [...checkIns, ...rules, ...logs, ...evaluations, ...journals]
  for (const record of relevantRecords) {
    const userId = idOf(record.user)
    if (userId) relevantUserIds.add(userId)
  }

  const reports: UserReport[] = [...relevantUserIds]
    .filter((userId) => !excludedUserIds.has(userId))
    .map((userId) => ({
      id: userId,
      name: userNames.get(userId) ?? `Unknown user #${userId}`,
      periodLabel,
      checkIns: checkIns.filter((record) => idOf(record.user) === userId),
      rules: rules.filter((record) => idOf(record.user) === userId),
      logs: logs.filter((record) => idOf(record.user) === userId),
      evaluations: evaluations.filter((record) => idOf(record.user) === userId),
      journals: journals.filter((record) => idOf(record.user) === userId),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const generatedAt = new Date().toISOString()
  const timestamp = generatedAt.replace(/[:.]/g, '-').replace('T', '_').replace('Z', '')
  const outputArgument = args.find((argument) => argument.startsWith('out='))?.slice(4)
  const outputDirectory = outputArgument
    ? path.resolve(projectRoot, outputArgument)
    : path.join(projectRoot, 'reports', `trading-gym-mindset-${timestamp}`)
  const userDirectory = path.join(outputDirectory, 'users')
  await mkdir(userDirectory, { recursive: true })

  const userFiles = new Map<string, string>()
  for (const report of reports) {
    const filename = `${String(report.id).replace(/[^a-zA-Z0-9-]/g, '')}-${slugify(report.name)}.html`
    userFiles.set(report.id, filename)
    const html = htmlDocument({
      title: `${report.name} — Trading Gym Mindset Report`,
      heroLabel: 'Confidential personal report',
      heroTitle: `${report.name} · Mindset`,
      heroDescription: `Your Trading Gym mindset data for ${periodLabel}: check-ins, personal rules, daily rule outcomes, journal reflections, and AI coaching evaluations.`,
      generatedAt,
      periodLabel,
      body: renderUserReport(report),
    })
    await writeFile(path.join(userDirectory, filename), html, 'utf8')
  }

  const global = buildGlobalStats(reports)
  const globalBody = `
    <section class="global-summary">
      <span class="eyebrow">Portfolio overview</span>
      <h2>Production data at a glance</h2>
      <div class="metrics">
        ${metricCard('Users with data', reports.length, 'mindset activity')}
        ${metricCard('Check-in days', global.data.checkIns.length, `${global.stats.completeCheckIns} fully complete`)}
        ${metricCard('Rule outcomes', global.stats.entries.length, global.stats.compliance === null ? 'no compliance data' : `${global.stats.compliance}% respected`)}
        ${metricCard('AI evaluations', global.data.evaluations.length, `${global.stats.completedEvaluations.length} completed`)}
        ${metricCard('Journal entries', global.data.journals.length, 'full text included')}
      </div>
    </section>
    <section class="directory">
      <h2>User directory</h2>
      <div class="directory-grid">
        ${reports
          .map((report) => {
            const stats = computeStats(report)
            return `<a class="directory-card" data-directory-name="${escapeHTML(report.name.toLowerCase())}" href="#user-${escapeHTML(report.id)}"><span><strong>${escapeHTML(report.name)}</strong><small>${report.checkIns.length} check-ins · ${stats.entries.length} rule outcomes · ${report.evaluations.length} AI evaluations</small></span><i>↓</i></a>`
          })
          .join('')}
      </div>
    </section>
    ${reports
      .map((report) => `<div id="user-${escapeHTML(report.id)}">${renderUserReport(report, `users/${userFiles.get(report.id)}`)}</div>`)
      .join('')}`

  const indexHTML = htmlDocument({
    title: 'Trading Gym Mindset — Production Report',
    heroLabel: 'Private admin export',
    heroTitle: 'Trading Gym · Mindset',
    heroDescription: `A human-readable production export for ${periodLabel} with statistics and the underlying user-written data: check-ins, rules, compliance notes, journals, and AI evaluations.`,
    generatedAt,
    periodLabel,
    body: globalBody,
    includeSearch: true,
  })
  await writeFile(path.join(outputDirectory, 'index.html'), indexHTML, 'utf8')
  await writeFile(path.join(outputDirectory, 'report-manifest.json'), JSON.stringify({
    generatedAt,
    dateRange: { start: startDate ?? null, end: endDate ?? null, label: periodLabel },
    excludedUserIds: [...excludedUserIds],
    activeOnly,
    users: reports.map((report) => ({
      id: report.id,
      name: report.name,
      file: `users/${userFiles.get(report.id)}`,
      checkIns: report.checkIns.length,
      disciplineLogs: report.logs.length,
      evaluations: report.evaluations.length,
      journals: report.journals.length,
    })),
  }, null, 2), 'utf8')

  let completeDataPath: string | null = null
  if (requestedEmail) {
    const report = reports[0]
    const user = users[0]
    if (!report || !user) throw new Error('Single-user export could not be assembled')
    const derivedInsightSnapshot = await buildClientDerivedInsightSnapshot(report)
    completeDataPath = path.join(outputDirectory, 'complete-mindset-data.json')
    await writeFile(
      completeDataPath,
      JSON.stringify({
        exportMetadata: {
          generatedAt,
          databaseMode: 'read-only',
          scope: 'Trading Gym Mindset — one exact production user',
          dateRange: {
            start: startDate ?? null,
            end: endDate ?? null,
            label: periodLabel,
            dateFieldPolicy: 'Check-ins, discipline logs, AI evaluations, and journals are filtered by their primary date field. Discipline rules are included as a current reference snapshot.',
          },
        },
        sourceNotes: {
          aiEvaluations: 'Stored in mindset_evaluations. The complete generated AI output is included below for every evaluation and regeneration.',
          deterministicInsights: 'The /mental-check-ins/insights response is generated server-side on request from the stored check-ins; it is not persisted as its own record.',
          whatYouMightNotKnowAboutYourself: 'Computed client-side from stored AI pattern tags, AI scores, and self-reported check-ins. The exact current derived snapshot is included below.',
          disciplineRules: 'Rules are not day-scoped records. All current rule definitions are included so September discipline entries remain understandable.',
        },
        user,
        storedProductionData: {
          mentalCheckIns: report.checkIns,
          disciplineRules: report.rules,
          disciplineLogs: report.logs,
          mindsetEvaluations: report.evaluations,
          mindsetJournal: report.journals,
        },
        clientDerivedData: {
          whatYouMightNotKnowAboutYourself: derivedInsightSnapshot,
        },
      }, null, 2),
      'utf8',
    )
  }

  console.log(
    JSON.stringify({
      outputDirectory,
      index: path.join(outputDirectory, 'index.html'),
      completeData: completeDataPath,
      userReports: reports.length,
      records: {
        checkIns: global.data.checkIns.length,
        rules: global.data.rules.length,
        disciplineLogs: global.data.logs.length,
        evaluations: global.data.evaluations.length,
        journals: global.data.journals.length,
      },
    }, null, 2),
  )
}

run().catch((error) => {
  const safeMessage = error instanceof Error ? error.message.replace(/postgres(?:ql)?:\/\/[^@]+@/gi, 'postgresql://***@') : String(error)
  console.error(`Mindset report generation failed: ${safeMessage}`)
  process.exitCode = 1
})
