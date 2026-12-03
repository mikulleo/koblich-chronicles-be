// End-to-end checks of the membership API.
// Run through `pnpm test:membership` (tests/membership/run.sh), which starts a local backend
// on port 3100 and the stand-in PayPal on 3199 against the local docker database.
import { execSync } from 'node:child_process'

const API = `http://localhost:${process.env.BE_PORT ?? 3100}/api`
const MOCK = `http://localhost:${process.env.MOCK_PORT ?? 3199}`
const run = Date.now().toString(36)
let failures = 0
const ok = (cond, label, extra = '') => {
  if (!cond) failures++
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  -> ' + extra}`)
}
const call = async (method, path, { token, body, base = API } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `JWT ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let data = null
  try { data = await res.json() } catch {}
  return { status: res.status, data }
}
const sql = (q) => execSync(`docker exec koblich_chronicles_postgres psql -U admin -d koblich_chronicles_db -tAc "${q}"`).toString().trim()
const register = async (name, extra = {}) => {
  const email = `${name}-${run}@example.test`
  const created = await call('POST', '/users', { body: { name, email, password: 'Test-pass-123', country: 'CZ', ...extra } })
  const login = await call('POST', '/users/login', { body: { email, password: 'Test-pass-123' } })
  return { email, id: login.data.user.id, token: login.data.token, created }
}
const future = (days) => new Date(Date.now() + days * 864e5).toISOString()
// For the endpoints that answer with a file instead of JSON
const download = async (path, { token, body } = {}) => {
  const res = await fetch(`${API}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `JWT ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const bytes = Buffer.from(await res.arrayBuffer())
  return {
    status: res.status,
    type: res.headers.get('content-type') ?? '',
    disposition: res.headers.get('content-disposition') ?? '',
    cache: res.headers.get('cache-control') ?? '',
    bytes,
    isPdf: bytes.subarray(0, 5).toString() === '%PDF-',
  }
}
const richText = (text) => ({ root: { type: 'root', format: '', indent: 0, version: 1, direction: 'ltr', children: [
  { type: 'heading', tag: 'h2', format: '', indent: 0, version: 1, direction: 'ltr', children: [{ type: 'text', text: 'Market view', format: 0, detail: 0, mode: 'normal', style: '', version: 1 }] },
  { type: 'paragraph', format: '', indent: 0, version: 1, direction: 'ltr', textFormat: 0, children: [{ type: 'text', text, format: 0, detail: 0, mode: 'normal', style: '', version: 1 }] },
] } })

// ---------- users
const a = await register('member-a', { membership: { status: 'active', plan: 'complimentary' }, roles: ['admin'] })
const b = await register('visitor-b')
const adm = await register('admin-local')
sql(`update users_roles set value='admin' where parent_id=${adm.id}`)
adm.token = (await call('POST', '/users/login', { body: { email: adm.email, password: 'Test-pass-123' } })).data.token

let me = await call('GET', '/membership/me', { token: a.token })
ok(me.data?.membership?.isMember === false && me.data.membership.status === 'none', 'sign-up cannot smuggle in a membership', JSON.stringify(me.data))
ok(me.data?.membership?.isAdmin === false, 'sign-up cannot smuggle in the admin role')

// ---------- account security
let r = await call('PATCH', `/users/${a.id}`, { token: a.token, body: { membership: { status: 'active', plan: 'yearly' } } })
me = await call('GET', '/membership/me', { token: a.token })
ok(me.data.membership.isMember === false, 'a user cannot PATCH themselves into a member', JSON.stringify(me.data))
r = await call('PATCH', `/users/${a.id}`, { token: a.token, body: { name: 'Member A renamed' } })
ok(r.status === 200 && r.data?.doc?.name === 'Member A renamed', 'a user can still edit their own profile', `${r.status}`)
r = await call('PATCH', `/users/${b.id}`, { token: a.token, body: { name: 'hacked' } })
ok(r.status === 403 || r.status === 404, "a user cannot change someone else's account", `${r.status}`)
r = await call('DELETE', `/users/${b.id}`, { token: a.token })
ok(r.status === 403 || r.status === 404, "a user cannot delete someone else's account", `${r.status}`)
r = await call('GET', '/users?limit=500', { token: a.token })
ok(r.data?.docs?.length === 1 && r.data.docs[0].id === a.id, 'a user can list only themselves', `${r.data?.docs?.length}`)
r = await call('GET', '/users/me', { token: a.token })
ok(r.data?.user?.id === a.id, '/users/me still works')
for (const c of ['weekly-notes', 'member-questions', 'session-requests', 'session-interest']) {
  r = await call('GET', `/${c}`, { token: a.token })
  ok(r.status === 403, `generic REST for ${c} is closed to users`, `${r.status}`)
}
r = await call('POST', '/globals/membership-config', { token: a.token, body: { enabled: true } })
ok(r.status === 403, 'a user cannot change membership settings', `${r.status}`)

// ---------- admin: settings + a weekly note
// The local database may already hold founding-member plans (from trying the checkout by hand);
// these checks start without them, and run.sh puts the settings back at the end.
r = await call('POST', '/globals/membership-config', { token: adm.token, body: { enabled: true, paypal: { monthlyPlanId: 'P-MONTH', yearlyPlanId: 'P-YEAR', foundingMonthlyPlanId: null, foundingYearlyPlanId: null } } })
ok(r.status === 200, 'admin can change membership settings', `${r.status} ${JSON.stringify(r.data)?.slice(0, 200)}`)
r = await call('GET', '/membership/config')
ok(r.data.enabled === true && r.data.paypal.monthlyPlanId === 'P-MONTH', 'public config shows live + plan IDs')
const cfg = r.data
ok(cfg.qa?.answerWithinDays === 14 && !('cadence' in cfg.qa) && !('nextRound' in cfg.qa), 'config says how long a Q&A answer may take: two weeks at the latest, no fixed round day', JSON.stringify(cfg.qa))

// ---------- PayPal activation
const subId = `I-TEST${run.toUpperCase()}`
await call('POST', `/__set/subscriptions/${subId}`, { base: MOCK, body: { plan_id: 'P-MONTH', status: 'ACTIVE', custom_id: `user-${a.id}`, start_time: new Date().toISOString(), billing_info: { next_billing_time: future(30) } } })
r = await call('POST', '/membership/paypal/activate', { token: b.token, body: { subscriptionId: subId } })
ok(r.status === 403, "someone else's subscription cannot be claimed", `${r.status}`)
r = await call('POST', '/membership/paypal/activate', { token: a.token, body: { subscriptionId: 'I-DOESNOTEXIST' } })
ok(r.status === 404, 'unknown subscription is rejected', `${r.status}`)
r = await call('POST', '/membership/paypal/activate', { token: a.token, body: { subscriptionId: subId } })
ok(r.status === 200 && r.data.membership.isMember && r.data.membership.plan === 'monthly', 'approved subscription activates the membership', `${r.status} ${JSON.stringify(r.data)}`)

// ---------- weekly notes
const draft = await call('POST', '/weekly-notes', { token: adm.token, body: { title: `Week test ${run}`, teaser: 'Public teaser text.', content: richText('Members-only body text.'), status: 'draft' } })
ok(draft.status === 201, 'admin can create a weekly note', `${draft.status} ${JSON.stringify(draft.data)?.slice(0, 300)}`)
const noteId = draft.data.doc.id
r = await call('GET', '/membership/notes')
ok(!r.data.notes.some((n) => n.id === noteId), 'drafts are not listed publicly')
r = await call('GET', `/membership/notes/${noteId}`, { token: a.token })
ok(r.status === 404, 'a draft is not readable even by a member', `${r.status}`)
// The local database may hold real members besides the test one (e.g. a sandbox subscription
// made while trying the checkout by hand) — they get the note too, so count them first.
const otherMembers = Number(sql("select count(*) from users where email not like '%@example.test' and coalesce(membership_email_notes, true) and ((membership_status = 'active' and (membership_current_period_end is null or membership_current_period_end > now())) or (membership_status = 'cancelled' and membership_current_period_end > now()))"))
r = await call('PATCH', `/weekly-notes/${noteId}`, { token: adm.token, body: { status: 'published' } })
ok(r.status === 200 && r.data.doc.publishedAt, 'publishing sets the date')
r = await call('GET', '/membership/notes')
const listed = r.data.notes.find((n) => n.id === noteId)
ok(listed && listed.teaser === 'Public teaser text.' && !('html' in listed) && !('content' in listed), 'public list shows title + teaser only', JSON.stringify(listed))
r = await call('GET', `/membership/notes/${noteId}`)
ok(r.data.note.locked === true && r.data.note.html === null, 'visitor gets the teaser, content locked')
r = await call('GET', `/membership/notes/${noteId}`, { token: b.token })
ok(r.data.note.locked === true && r.data.note.html === null, 'signed-in non-member: content locked')
r = await call('GET', `/membership/notes/${noteId}`, { token: a.token })
ok(r.data.note.locked === false && /Members-only body text/.test(r.data.note.html) && /<h2/.test(r.data.note.html), 'member reads the full note as HTML', JSON.stringify(r.data).slice(0, 300))
await new Promise((res) => setTimeout(res, 9000))
r = await call('GET', `/weekly-notes/${noteId}`, { token: adm.token })
ok(Boolean(r.data.emailSentAt) && r.data.emailRecipients === 2 + otherMembers, 'published note emailed once: the test member + admin copy (+ members already in the local database)', `sentAt ${r.data.emailSentAt} recipients ${r.data.emailRecipients}, expected ${2 + otherMembers}`)
await call('PATCH', `/weekly-notes/${noteId}`, { token: adm.token, body: { title: `Week test ${run} (edited)` } })
await new Promise((res) => setTimeout(res, 4000))
const again = await call('GET', `/weekly-notes/${noteId}`, { token: adm.token })
ok(again.data.emailSentAt === r.data.emailSentAt, 'editing a published note does not re-send the email')
// The note as a PDF: on request only, for members only
let file = await download(`/membership/notes/${noteId}/pdf`)
ok(file.status === 401 && !file.isPdf, 'a visitor cannot download a note as PDF', `${file.status}`)
file = await download(`/membership/notes/${noteId}/pdf`, { token: b.token })
ok(file.status === 403 && !file.isPdf, 'a signed-in non-member cannot download a note as PDF', `${file.status}`)
file = await download(`/membership/notes/${noteId}/pdf`, { token: a.token })
ok(file.status === 200 && file.isPdf && file.bytes.length > 20000 && /application\/pdf/.test(file.type), 'a member downloads the note as a PDF', `${file.status} ${file.type} ${file.bytes.length} bytes`)
ok(/^attachment; filename="koblich-chronicles-weekly-note-\d{4}-\d{2}-\d{2}\.pdf"$/.test(file.disposition) && /no-store/.test(file.cache), 'the PDF comes as a dated download that is not cached by anyone in between', `${file.disposition} | ${file.cache}`)
const sameAgain = await download(`/membership/notes/${noteId}/pdf`, { token: a.token })
ok(sameAgain.isPdf && Buffer.compare(sameAgain.bytes, file.bytes) === 0, 'asking again returns the very same file (built once per version of the note)')
await call('PATCH', `/weekly-notes/${noteId}`, { token: adm.token, body: { teaser: 'Public teaser text, edited.' } })
const afterEdit = await download(`/membership/notes/${noteId}/pdf`, { token: a.token })
ok(afterEdit.isPdf && Buffer.compare(afterEdit.bytes, file.bytes) !== 0, 'editing the note gives a new PDF')
await call('PATCH', `/weekly-notes/${noteId}`, { token: adm.token, body: { teaser: 'Public teaser text.' } })
// Paging through the archive: two older notes and a draft between them
const archived = async (title, publishedAt, status) =>
  (await call('POST', '/weekly-notes', { token: adm.token, body: { title, teaser: 'Teaser.', status, publishedAt, emailMembers: false } })).data.doc.id
const oldest = await archived(`Archive A ${run}`, '2001-01-01T12:00:00.000Z', 'published')
const hidden = await archived(`Archive draft ${run}`, '2001-01-04T12:00:00.000Z', 'draft')
const older = await archived(`Archive B ${run}`, '2001-01-08T12:00:00.000Z', 'published')
r = await call('GET', `/membership/notes/${older}`)
ok(r.data.note.older?.id === oldest && r.data.note.newer && r.data.note.newer.id !== hidden, 'a note links to the notes before and after it, skipping drafts', JSON.stringify([r.data.note.older, r.data.note.newer]))
r = await call('GET', `/membership/notes/${oldest}`)
ok(r.data.note.older === null && r.data.note.newer?.id === older, 'the oldest note only links forward', JSON.stringify([r.data.note.older, r.data.note.newer]))
// Checking the PDF before publishing: a draft's PDF exists for the admin only
file = await download(`/membership/notes/${hidden}/pdf`, { token: a.token })
ok(file.status === 404 && !file.isPdf, "a member cannot download a draft's PDF", `${file.status}`)
file = await download(`/membership/notes/${hidden}/pdf`, { token: adm.token })
ok(file.status === 200 && file.isPdf, "the admin can download a draft's PDF", `${file.status}`)
const unsaved = { title: `Not saved yet ${run}`, teaser: 'Only in the editor.', content: richText('Typed a moment ago.') }
file = await download('/membership/admin/notes/preview-pdf', { token: a.token, body: unsaved })
ok(file.status === 403 && !file.isPdf, 'the PDF preview of the editor is closed to members', `${file.status}`)
file = await download('/membership/admin/notes/preview-pdf', { body: unsaved })
ok(file.status === 403 && !file.isPdf, 'the PDF preview of the editor is closed to visitors', `${file.status}`)
file = await download('/membership/admin/notes/preview-pdf', { token: adm.token, body: unsaved })
ok(file.status === 200 && file.isPdf && /^inline;/.test(file.disposition), 'the admin previews the PDF of a note that is not saved yet', `${file.status} ${file.disposition}`)
r = await call('GET', '/membership/notes', { token: adm.token })
ok(!r.data.notes.some((n) => n.title === unsaved.title), 'previewing saves nothing')

// ---------- Q&A
file = await download('/membership/questions/pdf')
ok(file.status === 401 && !file.isPdf, 'a visitor cannot download the Q&A as PDF', `${file.status}`)
file = await download('/membership/questions/pdf', { token: b.token })
ok(file.status === 403 && !file.isPdf, 'a non-member cannot download the Q&A as PDF', `${file.status}`)
r = await call('GET', '/membership/questions', { token: b.token })
ok(r.status === 403 && r.data.code === 'membership_required', 'Q&A is closed to non-members', `${r.status}`)
r = await call('POST', '/membership/questions', { token: b.token, body: { question: 'Can a non-member ask a question here?' } })
ok(r.status === 403, 'non-member cannot ask')
const q1 = await call('POST', '/membership/questions', { token: a.token, body: { question: 'How do you judge whether a rally attempt is real?', wantsVideo: true, videoUrl: 'https://example.com/video' } })
ok(q1.status === 201 && !('wantsVideo' in q1.data.question) && !('videoUrl' in q1.data.question), 'member asks; a video request is ignored')
const q2 = await call('POST', '/membership/questions', { token: a.token, body: { question: 'A private question about my own situation.', keepPrivate: true } })
await call('POST', '/membership/questions', { token: a.token, body: { question: 'Third question to reach the limit of three.' } })
r = await call('POST', '/membership/questions', { token: a.token, body: { question: 'Fourth question should be refused for now.' } })
ok(r.status === 429, 'fourth open question is refused', `${r.status}`)
r = await call('PATCH', `/member-questions/${q1.data.question.id}`, { token: adm.token, body: { status: 'answered' } })
ok(r.status >= 400, 'cannot mark answered without an answer', `${r.status}`)
r = await call('PATCH', `/member-questions/${q1.data.question.id}`, { token: adm.token, body: { status: 'answered', answer: richText('Follow-through day plus leaders acting right.') } })
ok(r.status === 200 && r.data.doc.answeredAt, 'admin answers a question')
await call('PATCH', `/member-questions/${q2.data.question.id}`, { token: adm.token, body: { status: 'answered', answer: richText('Private answer.') } })
r = await call('GET', '/membership/questions', { token: a.token })
const mine = r.data.mine.find((q) => q.id === q1.data.question.id)
ok(mine?.status === 'answered' && /Follow-through/.test(mine.answerHtml), 'asker sees the answer')
ok(r.data.openCount === 1, 'open count went down after answers', `${r.data.openCount}`)
// second member (granted by admin by hand)
r = await call('PATCH', `/users/${b.id}`, { token: adm.token, body: { membership: { status: 'active', plan: 'complimentary', provider: 'manual' } } })
ok(r.status === 200, 'admin can grant a complimentary membership', `${r.status}`)
r = await call('GET', '/membership/questions', { token: b.token })
ok(r.status === 200 && r.data.answered.some((q) => q.id === q1.data.question.id), 'other members see answered questions')
ok(!r.data.answered.some((q) => q.id === q2.data.question.id), 'a private question stays private')
ok(!JSON.stringify(r.data.answered).includes(a.email) && !JSON.stringify(r.data.answered).includes('Member A'), "other members never see who asked")
// The answers as a PDF: what each member can read on the page, nothing more
const askerPdf = await download('/membership/questions/pdf', { token: a.token })
ok(askerPdf.status === 200 && askerPdf.isPdf && /^attachment; filename="koblich-chronicles-qa-\d{4}-\d{2}-\d{2}\.pdf"$/.test(askerPdf.disposition), 'a member downloads the answered Q&A as a PDF', `${askerPdf.status} ${askerPdf.disposition}`)
const otherPdf = await download('/membership/questions/pdf', { token: b.token })
ok(otherPdf.status === 200 && otherPdf.isPdf && Buffer.compare(otherPdf.bytes, askerPdf.bytes) !== 0, "another member's Q&A PDF is a different file (it leaves out the asker's private question)", `${otherPdf.status}`)
// Reading the text needs poppler's pdftotext; without it these two checks are skipped
const textOf = (bytes) => {
  try { return execSync('pdftotext -q - -', { input: bytes, stdio: ['pipe', 'pipe', 'ignore'] }).toString().replace(/\s+/g, ' ') } catch { return null }
}
const askerText = textOf(askerPdf.bytes)
if (askerText !== null) {
  ok(/How do you judge whether a rally attempt is real\?/.test(askerText) && /Follow-through day/.test(askerText) && /A private question about my own situation/.test(askerText) && /Private answer/.test(askerText), "the asker's PDF holds the questions with their answers, the private one included", askerText.slice(0, 400))
  const otherText = textOf(otherPdf.bytes)
  ok(/How do you judge whether a rally attempt is real\?/.test(otherText) && !/private question/i.test(otherText) && !/Private answer/.test(otherText) && !otherText.includes(a.email) && !/Member A/.test(otherText), "another member's PDF has the shared answer, not the private one, and never who asked", otherText.slice(0, 400))
}

// ---------- 1-on-1: first a survey, no offer and no price
const settings = (await call('GET', '/globals/membership-config', { token: adm.token })).data
const setOneOnOneMode = (mode) => call('POST', '/globals/membership-config', { token: adm.token, body: { oneOnOne: { ...settings.oneOnOne, mode } } })
await setOneOnOneMode('survey')
r = await call('GET', '/membership/config')
ok(r.data.oneOnOne.mode === 'survey' && r.data.oneOnOne.price === null && r.data.oneOnOne.priceRanges.length >= 3, 'survey mode: no price is announced, price ranges are offered', JSON.stringify(r.data.oneOnOne))
r = await call('POST', '/membership/sessions', { token: a.token, body: { topic: 'I would like to review my position sizing and sell rules with you.' } })
ok(r.status === 403, 'survey mode: a session cannot be requested', `${r.status}`)
// Anyone can answer — no account needed, and whether or not the membership is switched on
r = await call('GET', '/membership/session-interest')
ok(r.status === 200 && r.data.mine === null && !('results' in r.data), 'the survey is open without an account', `${r.status} ${JSON.stringify(r.data)}`)
r = await call('POST', '/membership/session-interest', { body: { wouldUse: 'yes', priceRange: '50_99' } })
ok(r.status === 400, 'an answer without an account needs the browser ID', `${r.status}`)
const browser1 = `test-browser-${Date.now()}-one`
const browser2 = `test-browser-${Date.now()}-two`
await call('POST', '/globals/membership-config', { token: adm.token, body: { enabled: false } })
r = await call('POST', '/membership/session-interest', { body: { wouldUse: 'yes', priceRange: '150_249', visitor: browser1, source: 'trades' } })
ok(r.status === 201 && sql(`select (user_id is null)||'|'||source||'|'||is_member from session_interest where visitor='${browser1}'`) === 'true|trades|false', 'a visitor without an account answers on the Trades page, membership switched off', `${r.status} ${JSON.stringify(r.data)}`)
await call('POST', '/globals/membership-config', { token: adm.token, body: { enabled: settings.enabled } })
r = await call('POST', '/membership/session-interest', { body: { wouldUse: 'no', visitor: browser1, source: 'one_on_one' } })
ok(r.status === 200 && sql(`select count(*)||'|'||min(would_use::text)||'|'||min(source::text) from session_interest where visitor='${browser1}'`) === '1|no|one_on_one', 'the same browser answering again replaces its answer', `${r.status}`)
r = await call('GET', `/membership/session-interest?visitor=${browser1}`)
ok(r.status === 200 && r.data.mine?.wouldUse === 'no', 'the browser gets its own answer back', JSON.stringify(r.data))
r = await call('GET', `/membership/session-interest?visitor=${browser2}`)
ok(r.status === 200 && r.data.mine === null, "another browser does not see it", JSON.stringify(r.data))
const w = await register('visitor-w')
r = await call('POST', '/membership/session-interest', { body: { wouldUse: 'maybe', priceRange: '100_149', visitor: browser2 } })
r = await call('POST', '/membership/session-interest', { token: w.token, body: { wouldUse: 'yes', priceRange: '100_149', visitor: browser2 } })
ok(r.status === 200 && sql(`select count(*)||'|'||min(user_id)||'|'||min(would_use::text) from session_interest where visitor='${browser2}' or user_id=${w.id}`) === `1|${w.id}|yes`, 'signing in moves the browser answer onto the account (one answer, not two)', `${r.status}`)
r = await call('GET', `/membership/session-interest?visitor=${browser2}`)
ok(r.status === 200 && r.data.mine === null, "signed out, the browser no longer unlocks the account's answer", JSON.stringify(r.data))
r = await call('POST', '/membership/session-interest', { body: { wouldUse: 'no', visitor: browser2 } })
ok(r.status === 409 && sql(`select would_use from session_interest where user_id=${w.id}`) === 'yes', "signed out, the browser cannot overwrite the account's answer", `${r.status}`)
// (visitor-b was given a complimentary membership further up, so a fresh account answers here)
const v = await register('visitor-v')
r = await call('POST', '/membership/session-interest', { token: v.token, body: { wouldUse: 'perhaps', priceRange: '50_99' } })
ok(r.status === 400, 'survey: an unknown answer is rejected', `${r.status}`)
r = await call('POST', '/membership/session-interest', { token: v.token, body: { wouldUse: 'yes', priceRange: 'a-million' } })
ok(r.status === 400, 'survey: "yes" needs one of the offered price ranges', `${r.status}`)
r = await call('POST', '/membership/session-interest', { token: v.token, body: { wouldUse: 'yes', priceRange: '100_149' } })
ok(r.status === 201 && r.data.mine.priceRange === '100_149', 'a non-member can answer the survey', `${r.status} ${JSON.stringify(r.data)}`)
r = await call('POST', '/membership/session-interest', { token: v.token, body: { wouldUse: 'maybe', priceRange: '50_99' } })
ok(r.status === 200 && sql(`select count(*)||'|'||min(would_use::text)||'|'||bool_or(is_member) from session_interest where user_id=${v.id}`) === '1|maybe|false', 'answering again replaces the answer (one per account)', `${r.status}`)
r = await call('POST', '/membership/session-interest', { token: a.token, body: { wouldUse: 'no', priceRange: '250_plus' } })
ok(r.status === 201 && r.data.mine.priceRange === null && sql(`select (price_range is null)||'|'||is_member from session_interest where user_id=${a.id}`) === 'true|true', '"no" stores no price; a member is recorded as a member', `${r.status} ${JSON.stringify(r.data)}`)
r = await call('GET', '/membership/session-interest', { token: v.token })
ok(r.status === 200 && r.data.mine.wouldUse === 'maybe' && !('results' in r.data), 'a visitor sees only their own answer', JSON.stringify(r.data))
r = await call('GET', '/membership/session-interest', { token: adm.token })
const maybe = r.data.results?.wouldUse.find((x) => x.value === 'maybe')
const midRange = r.data.results?.priceRanges.find((x) => x.value === '50_99')
ok(r.data.results?.count >= 2 && r.data.results.members >= 1 && maybe?.count >= 1 && midRange?.count >= 1, 'the admin sees the tally of all answers', JSON.stringify(r.data.results))
ok(r.data.results?.accounts >= 3 && r.data.results.count > r.data.results.accounts, 'the tally tells signed-in answers from visitors without an account', JSON.stringify(r.data.results))

// ---------- 1-on-1: requests, once switched on
await setOneOnOneMode('requests')
r = await call('GET', '/membership/config')
ok(r.data.oneOnOne.mode === 'requests' && typeof r.data.oneOnOne.price === 'number' && r.data.oneOnOne.durationMinutes >= 10, 'requests mode: the price and length are announced up front', JSON.stringify(r.data.oneOnOne))
cfg.oneOnOne = r.data.oneOnOne
r = await call('POST', '/membership/session-interest', { token: b.token, body: { wouldUse: 'yes', priceRange: '50_99' } })
ok(r.status === 403, 'requests mode: the survey is closed', `${r.status}`)
r = await call('POST', '/membership/sessions', { token: a.token, body: { topic: 'short' } })
ok(r.status === 400, 'a 1-on-1 request needs a real description')
const s1 = await call('POST', '/membership/sessions', { token: a.token, body: { topic: 'I would like to review my position sizing and sell rules with you.', availability: 'CET, evenings' } })
ok(s1.status === 201 && s1.data.session.status === 'requested', 'member requests a 1-on-1')
ok(s1.data.session.price === cfg.oneOnOne.price && s1.data.session.durationMinutes === cfg.oneOnOne.durationMinutes, 'the request carries the announced price and length', JSON.stringify([s1.data.session.price, s1.data.session.durationMinutes]))
const sid = s1.data.session.id
r = await call('POST', '/membership/sessions', { token: a.token, body: { topic: 'A second request while the first is still pending.' } })
ok(r.status === 409, 'only one pending request at a time')
r = await call('POST', `/membership/sessions/${sid}/pay`, { token: a.token })
ok(r.status === 409, 'cannot pay before approval', `${r.status}`)
r = await call('POST', `/membership/sessions/${sid}/pay`, { token: b.token })
ok(r.status === 404, "cannot touch someone else's request", `${r.status}`)
r = await call('PATCH', `/session-requests/${sid}`, { token: adm.token, body: { status: 'approved', price: null } })
ok(r.status >= 400, 'approving needs a price', `${r.status}`)
r = await call('PATCH', `/session-requests/${sid}`, { token: adm.token, body: { status: 'approved', price: 150, responseNote: 'Happy to do it.' } })
ok(r.status === 200 && r.data.doc.status === 'approved', 'admin can still approve at a price agreed with this member')
const pay = await call('POST', `/membership/sessions/${sid}/pay`, { token: a.token })
ok(pay.status === 200 && /token=ORDER/.test(pay.data.approveUrl), 'approved request yields a PayPal approval link', JSON.stringify(pay.data))
const orderId = new URL(pay.data.approveUrl).searchParams.get('token')
r = await call('POST', `/membership/sessions/${sid}/capture`, { token: a.token })
ok(r.status === 402, 'coming back without paying does not confirm', `${r.status}`)
await call('POST', `/__approve/orders/${orderId}`, { base: MOCK })
r = await call('POST', `/membership/sessions/${sid}/capture`, { token: a.token })
ok(r.status === 200 && r.data.session.status === 'confirmed' && r.data.session.paidAt, 'payment captured → session confirmed', `${r.status} ${JSON.stringify(r.data)}`)
r = await call('POST', `/membership/sessions/${sid}/capture`, { token: a.token })
ok(r.status === 200 && r.data.session.status === 'confirmed', 'capturing twice is harmless')
const orders = (await call('GET', '/__orders', { base: MOCK })).data
const order = orders.find((o) => o.id === orderId)
ok(order.purchase_units[0].amount.value === '150.00' && order.purchase_units[0].custom_id === `session-${sid}`, 'order was for the approved price')
// free session for member B
const s2 = await call('POST', '/membership/sessions', { token: b.token, body: { topic: 'Early member — would love a quick chat about routines.' } })
r = await call('PATCH', `/session-requests/${s2.data.session.id}`, { token: adm.token, body: { status: 'approved', price: 0 } })
ok(r.data.doc.status === 'confirmed', 'price 0 confirms without payment', r.data?.doc?.status)
// withdraw
const s3 = await call('POST', '/membership/sessions', { token: a.token, body: { topic: 'Another topic I would like to go through with you.' } })
r = await call('POST', `/membership/sessions/${s3.data.session.id}/cancel`, { token: a.token })
ok(r.status === 200 && r.data.session.status === 'cancelled', 'member can withdraw a pending request')

// ---------- preferences, cancel, lapse
r = await call('POST', '/membership/preferences', { token: a.token, body: { emailNotes: false } })
ok(r.data.membership.emailNotes === false && r.data.membership.isMember, 'member can turn the weekly email off')
r = await call('POST', '/membership/cancel', { token: b.token })
ok(r.status === 400, 'nothing to cancel on a complimentary membership')
r = await call('POST', '/membership/cancel', { token: a.token })
ok(r.status === 200 && r.data.membership.status === 'cancelled' && r.data.membership.isMember === true && r.data.membership.currentPeriodEnd, 'cancel keeps access until the paid period ends', JSON.stringify(r.data))
const mockSub = (await call('GET', `/v1/billing/subscriptions/${subId}`, { base: MOCK })).data
ok(mockSub.status === 'CANCELLED', 'the PayPal subscription was really cancelled')
sql(`update users set membership_current_period_end = now() - interval '1 day' where id=${a.id}`)
r = await call('GET', '/membership/me', { token: a.token })
ok(r.data.membership.isMember === false, 'after the paid period the access ends', JSON.stringify(r.data))
r = await call('GET', `/membership/notes/${noteId}`, { token: a.token })
ok(r.data.note.locked === true, 'lapsed member: notes locked again')

// ---------- renewal sync + failed payment + account deletion
const c = await register('member-c')
const subC = `I-TESTC${run.toUpperCase()}`
await call('POST', `/__set/subscriptions/${subC}`, { base: MOCK, body: { plan_id: 'P-YEAR', status: 'ACTIVE', custom_id: `user-${c.id}`, billing_info: { next_billing_time: future(365) } } })
r = await call('POST', '/membership/paypal/activate', { token: c.token, body: { subscriptionId: subC } })
ok(r.data.membership.plan === 'yearly', 'yearly plan recognised')
// period ended locally, PayPal says renewed
sql(`update users set membership_current_period_end = now() - interval '5 day' where id=${c.id}`)
r = await call('GET', '/membership/me', { token: c.token })
ok(r.data.membership.isMember === true && new Date(r.data.membership.currentPeriodEnd) > new Date(), 'renewal is picked up from PayPal without a webhook', JSON.stringify(r.data))
// payment failed at PayPal
await call('POST', `/__set/subscriptions/${subC}`, { base: MOCK, body: { plan_id: 'P-YEAR', status: 'SUSPENDED', custom_id: `user-${c.id}`, billing_info: {} } })
sql(`update users set membership_current_period_end = now() - interval '5 day' where id=${c.id}`)
r = await call('GET', '/membership/me', { token: c.token })
ok(r.data.membership.isMember === false && r.data.membership.status === 'past_due', 'failed payment ends access', JSON.stringify(r.data))
await call('POST', `/__set/subscriptions/${subC}`, { base: MOCK, body: { plan_id: 'P-YEAR', status: 'ACTIVE', custom_id: `user-${c.id}`, billing_info: { next_billing_time: future(365) } } })
r = await call('GET', '/membership/me', { token: c.token })
ok(r.data.membership.isMember === true, 'access returns once PayPal collects the payment')
r = await call('DELETE', `/users/${c.id}`, { token: c.token })
ok(r.status === 200, 'member can delete their own account', `${r.status}`)
const afterDelete = (await call('GET', `/v1/billing/subscriptions/${subC}`, { base: MOCK })).data
ok(afterDelete.status === 'CANCELLED', 'deleting the account cancels the PayPal subscription')

// ---------- refunds and chargebacks made outside "Withdraw" end the access
const paid = (id, status, daysAgo) => ({ id, status, time: new Date(Date.now() - daysAgo * 864e5).toISOString(), amount_with_breakdown: { gross_amount: { currency_code: 'USD', value: '12.00' } } })
const refundCase = async (name, transactions, { cancelFirst = false } = {}) => {
  const u = await register(name)
  const sub = `I-${name.replace(/[^a-z]/gi, '').toUpperCase()}${run.toUpperCase()}`
  await call('POST', `/__set/subscriptions/${sub}`, { base: MOCK, body: { plan_id: 'P-MONTH', status: 'ACTIVE', custom_id: `user-${u.id}`, start_time: new Date(Date.now() - 40 * 864e5).toISOString(), billing_info: { next_billing_time: future(20) }, transactions: [] } })
  await call('POST', '/membership/paypal/activate', { token: u.token, body: { subscriptionId: sub } })
  if (cancelFirst) await call('POST', '/membership/cancel', { token: u.token })
  const current = (await call('GET', `/v1/billing/subscriptions/${sub}`, { base: MOCK })).data
  await call('POST', `/__set/subscriptions/${sub}`, { base: MOCK, body: { ...current, id: undefined, transactions } })
  sql(`update users set membership_last_synced_at = now() - interval '2 day' where id=${u.id}`)
  const me = (await call('GET', '/membership/me', { token: u.token })).data.membership
  const after = (await call('GET', `/v1/billing/subscriptions/${sub}`, { base: MOCK })).data
  return { u, me, after, refundedAt: sql(`select coalesce(membership_refunded_at::text, '') from users where id=${u.id}`) }
}
let rc = await refundCase('refund-full', [paid('SALE1', 'COMPLETED', 40), paid('SALE2', 'REFUNDED', 10), paid('SALE3', 'DECLINED', 1)])
ok(rc.me.isMember === false && rc.me.status === 'expired', 'a full refund of the current payment ends the access', JSON.stringify(rc.me))
ok(rc.after.status === 'CANCELLED', 'a full refund cancels the PayPal subscription', rc.after.status)
ok(rc.refundedAt !== '', 'the refund is recorded on the member')
rc = await refundCase('refund-chargeback', [paid('SALE4', 'REVERSED', 10)])
ok(rc.me.isMember === false && rc.after.status === 'CANCELLED', 'a chargeback ends the access and the subscription', JSON.stringify(rc.me))
rc = await refundCase('refund-old', [paid('SALE5', 'REFUNDED', 40), paid('SALE6', 'COMPLETED', 10)])
ok(rc.me.isMember === true && rc.after.status === 'ACTIVE', 'a refund of an earlier period leaves the current one alone', JSON.stringify(rc.me))
rc = await refundCase('refund-partial', [paid('SALE7', 'PARTIALLY_REFUNDED', 10)])
ok(rc.me.isMember === true && rc.after.status === 'ACTIVE', 'a partial refund leaves the membership running', JSON.stringify(rc.me))
rc = await refundCase('refund-cancelled', [paid('SALE8', 'REFUNDED', 10)], { cancelFirst: true })
ok(rc.me.isMember === false && rc.me.status === 'expired', 'a cancelled member who still had access loses it after a refund', JSON.stringify(rc.me))

// a member who asked questions and requested sessions can still delete their account
const d = await register('member-d')
await call('PATCH', `/users/${d.id}`, { token: adm.token, body: { membership: { status: 'active', plan: 'complimentary', provider: 'manual' } } })
await call('POST', '/membership/questions', { token: d.token, body: { question: 'A question from a member who will leave.' } })
await call('POST', '/membership/sessions', { token: d.token, body: { topic: 'A session request from a member who will leave.' } })
sql(`insert into session_interest (user_id, would_use, updated_at, created_at) values (${d.id}, 'yes', now(), now())`)
r = await call('DELETE', `/users/${d.id}`, { token: d.token })
ok(r.status === 200, 'a member with questions + requests can delete their account', `${r.status} ${JSON.stringify(r.data)?.slice(0, 200)}`)
ok(sql(`select count(*) from member_questions where user_id=${d.id}`) === '0' && sql(`select count(*) from session_requests where user_id=${d.id}`) === '0' && sql(`select count(*) from session_interest where user_id=${d.id}`) === '0', 'their questions, requests and survey answer are removed with the account')

console.log(`\n${failures === 0 ? 'ALL PASSED' : failures + ' FAILED'}`)
console.log(JSON.stringify({ a: { id: a.id, email: a.email }, b: { id: b.id, email: b.email }, adm: { id: adm.id, email: adm.email }, noteId }))
process.exit(failures ? 1 : 0)
