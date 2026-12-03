// Consent record, 14-day withdrawal, paid-session withdrawal and yearly renewal reminder.
// Run through `pnpm test:membership` (tests/membership/run.sh), which starts a local backend
// on port 3100 and the stand-in PayPal on 3199 against the local docker database.
import { execSync } from 'node:child_process'

const API = `http://localhost:${process.env.BE_PORT ?? 3100}/api`
const MOCK = `http://localhost:${process.env.MOCK_PORT ?? 3199}`
const run = Date.now().toString(36).toUpperCase()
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
const register = async (name) => {
  const email = `${name}-${run.toLowerCase()}@example.test`
  await call('POST', '/users', { body: { name, email, password: 'Test-pass-123', country: 'DE' } })
  const login = await call('POST', '/users/login', { body: { email, password: 'Test-pass-123' } })
  return { email, id: login.data.user.id, token: login.data.token }
}
const future = (days) => new Date(Date.now() + days * 864e5).toISOString()
const setSub = (id, userId, plan, status = 'ACTIVE', nextDays = 30) =>
  call('POST', `/__set/subscriptions/${id}`, { base: MOCK, body: { status, plan_id: plan, custom_id: `user-${userId}`, start_time: new Date().toISOString(), billing_info: { next_billing_time: future(nextDays) } } })
const mockSub = async (id) => (await call('GET', `/v1/billing/subscriptions/${id}`, { base: MOCK })).data

const cfg = (await call('GET', '/membership/config')).data
ok(/^\d{4}-\d{2}-\d{2}$/.test(cfg.termsVersion), 'config tells the checkout which terms version to show', JSON.stringify(cfg.termsVersion))

const adm = await register('contract-admin')
sql(`update users_roles set value='admin' where parent_id=${adm.id}`)
adm.token = (await call('POST', '/users/login', { body: { email: adm.email, password: 'Test-pass-123' } })).data.token

// ---------- subscribing records the consent and starts the 14 days
const m = await register('contract-monthly')
const sub1 = `I-M1${run}`
await setSub(sub1, m.id, cfg.paypal.monthlyPlanId)
let r = await call('POST', '/membership/paypal/activate', { token: m.token, body: { subscriptionId: sub1, termsVersion: cfg.termsVersion } })
ok(r.status === 200 && r.data.membership.isMember, 'member subscribes', `${r.status} ${JSON.stringify(r.data)}`)
ok(Boolean(r.data.membership.canWithdrawUntil), 'a fresh member is told they can still withdraw')
const until = new Date(r.data.membership.canWithdrawUntil).getTime() - Date.now()
ok(until > 14 * 864e5 && until <= 15 * 864e5 + 60000, 'the withdrawal window is 14 days (plus one day of slack)', `${until / 864e5}`)
let row = sql(`select membership_terms_version||'|'||(membership_terms_accepted_at is not null)||'|'||(membership_subscription_started_at is not null) from users where id=${m.id}`)
ok(row === `${cfg.termsVersion}|true|true`, 'terms version, consent time and contract start are recorded', row)
const started = sql(`select membership_subscription_started_at from users where id=${m.id}`)
await new Promise((res) => setTimeout(res, 1200))
r = await call('POST', '/membership/paypal/activate', { token: m.token, body: { subscriptionId: sub1 } })
ok(sql(`select membership_subscription_started_at from users where id=${m.id}`) === started && sql(`select membership_terms_version from users where id=${m.id}`) === cfg.termsVersion, 'calling activate again does not restart the clock or wipe the consent')
r = await call('POST', '/membership/paypal/activate', { token: m.token, body: { subscriptionId: sub1, termsVersion: '<script>' } })
ok(sql(`select membership_terms_version from users where id=${m.id}`) === cfg.termsVersion, 'junk in place of a terms version is ignored')

// ---------- withdrawing within 14 days
const stranger = await register('contract-stranger')
r = await call('POST', '/membership/withdraw', { token: stranger.token })
ok(r.status === 409, 'someone without a subscription has nothing to withdraw from', `${r.status}`)
r = await call('POST', '/membership/withdraw', {})
ok(r.status === 401, 'withdrawal needs a signed-in user', `${r.status}`)

r = await call('POST', '/membership/withdraw', { token: m.token })
ok(r.status === 200 && r.data.membership.isMember === false && r.data.membership.status === 'expired', 'withdrawal ends the membership at once', `${r.status} ${JSON.stringify(r.data)}`)
ok(Boolean(r.data.membership.withdrawnAt) && r.data.membership.canWithdrawUntil === null, 'withdrawal is recorded and cannot be repeated')
ok((await mockSub(sub1)).status === 'CANCELLED', 'the PayPal subscription is cancelled, so no further charge')
r = await call('GET', '/membership/questions', { token: m.token })
ok(r.status === 403, 'members area is closed after withdrawal', `${r.status}`)
r = await call('POST', '/membership/withdraw', { token: m.token })
ok(r.status === 409, 'a second withdrawal is refused', `${r.status}`)
row = sql(`select (membership_withdrawn_at is not null)||'|'||(membership_refunded_at is null) from users where id=${m.id}`)
ok(row === 'true|true', 'admin record shows "withdrew" with the refund still open', row)

// ---------- coming back later is a new contract with a new 14 days
const sub2 = `I-M2${run}`
await setSub(sub2, m.id, cfg.paypal.monthlyPlanId)
r = await call('POST', '/membership/paypal/activate', { token: m.token, body: { subscriptionId: sub2, termsVersion: cfg.termsVersion } })
ok(r.status === 200 && r.data.membership.isMember && Boolean(r.data.membership.canWithdrawUntil), 're-subscribing is a new contract with its own withdrawal period', JSON.stringify(r.data))

// ---------- after 14 days: no withdrawal, but cancelling still works
sql(`update users set membership_subscription_started_at = now() - interval '16 days' where id=${m.id}`)
r = await call('GET', '/membership/me', { token: m.token })
ok(r.data.membership.canWithdrawUntil === null && r.data.membership.isMember, 'after the period the withdrawal option disappears, membership stays')
r = await call('POST', '/membership/withdraw', { token: m.token })
ok(r.status === 409 && r.data.code === 'withdrawal_closed', 'a late withdrawal is refused with a clear reason', `${r.status}`)
ok((await mockSub(sub2)).status === 'ACTIVE', 'a refused withdrawal does not cancel anything')
r = await call('POST', '/membership/cancel', { token: m.token })
ok(r.status === 200 && r.data.membership.status === 'cancelled' && r.data.membership.isMember, 'ordinary cancel still works and keeps access to the period end')

// ---------- last day of the period still counts
const edge = await register('contract-edge')
const sub3 = `I-E1${run}`
await setSub(sub3, edge.id, cfg.paypal.monthlyPlanId)
await call('POST', '/membership/paypal/activate', { token: edge.token, body: { subscriptionId: sub3, termsVersion: cfg.termsVersion } })
sql(`update users set membership_subscription_started_at = now() - interval '13 days 23 hours' where id=${edge.id}`)
r = await call('POST', '/membership/withdraw', { token: edge.token })
ok(r.status === 200, 'withdrawal on the 14th day is accepted', `${r.status}`)

// ---------- yearly renewal reminder
const y = await register('contract-yearly')
const subY = `I-Y1${run}`
await setSub(subY, y.id, cfg.paypal.yearlyPlanId, 'ACTIVE', 20)
await call('POST', '/membership/paypal/activate', { token: y.token, body: { subscriptionId: subY, termsVersion: cfg.termsVersion } })
const far = await register('contract-yearly-far')
const subF = `I-Y2${run}`
await setSub(subF, far.id, cfg.paypal.yearlyPlanId, 'ACTIVE', 200)
await call('POST', '/membership/paypal/activate', { token: far.token, body: { subscriptionId: subF, termsVersion: cfg.termsVersion } })
const mo = await register('contract-monthly-2')
const subMo = `I-M3${run}`
await setSub(subMo, mo.id, cfg.paypal.monthlyPlanId, 'ACTIVE', 20)
await call('POST', '/membership/paypal/activate', { token: mo.token, body: { subscriptionId: subMo, termsVersion: cfg.termsVersion } })
const gone = await register('contract-yearly-gone')
const subG = `I-Y3${run}`
await setSub(subG, gone.id, cfg.paypal.yearlyPlanId, 'ACTIVE', 20)
await call('POST', '/membership/paypal/activate', { token: gone.token, body: { subscriptionId: subG, termsVersion: cfg.termsVersion } })
await call('POST', `/v1/billing/subscriptions/${subG}/cancel`, { base: MOCK, body: {} }) // cancelled directly in PayPal

r = await call('POST', '/membership/admin/run-reminders', { token: y.token })
ok(r.status === 403, 'only an admin can trigger the reminder run', `${r.status}`)
r = await call('POST', '/membership/admin/run-reminders', { token: adm.token })
ok(r.status === 200 && r.data.sent === 1, 'exactly one reminder goes out: the yearly plan renewing in 20 days', JSON.stringify(r.data))
ok(sql(`select membership_renewal_reminder_for is not null from users where id=${y.id}`) === 't', 'the reminded renewal date is remembered')
ok(sql(`select membership_renewal_reminder_for is null from users where id=${far.id}`) === 't', 'a yearly plan renewing in 200 days is not reminded yet')
ok(sql(`select membership_renewal_reminder_for is null from users where id=${mo.id}`) === 't', 'monthly plans get no reminder')
ok(sql(`select membership_renewal_reminder_for is null from users where id=${gone.id}`) === 't' && sql(`select membership_status from users where id=${gone.id}`) === 'cancelled', 'someone who already cancelled in PayPal gets no reminder')
r = await call('POST', '/membership/admin/run-reminders', { token: adm.token })
ok(r.status === 200 && r.data.sent === 0, 'running it again sends nothing twice', JSON.stringify(r.data))

// ---------- paid 1-on-1: withdrawal before it takes place
ok(Array.isArray(cfg.notSoldIn) && cfg.notSoldIn.includes('GB'), 'config lists the countries the membership is not sold in (default GB)', JSON.stringify(cfg.notSoldIn))
r = await call('GET', '/membership/me', { token: y.token })
ok(r.data.membership.country === 'DE', "the member's sign-up country is available to the checkout", JSON.stringify(r.data.membership.country))

r = await call('POST', '/membership/sessions', { token: y.token, body: { topic: 'I would like to go through my routine and how I review my week.', availability: 'evenings CET' } })
const sid = r.data?.session?.id
ok(r.status === 201 || r.status === 200, 'member requests a 1-on-1', `${r.status} ${JSON.stringify(r.data)}`)
r = await call('POST', `/membership/sessions/${sid}/withdraw`, { token: y.token })
ok(r.status === 409, 'nothing to withdraw from before the session is paid', `${r.status}`)
r = await call('PATCH', `/session-requests/${sid}`, { token: adm.token, body: { status: 'approved', price: 150 } })
ok(r.status === 200, 'admin approves with a price', `${r.status}`)
r = await call('POST', `/membership/sessions/${sid}/pay`, { token: y.token })
const orderId = new URL(r.data.approveUrl).searchParams.get('token')
await call('POST', `/__approve/orders/${orderId}`, { base: MOCK, body: {} })
r = await call('POST', `/membership/sessions/${sid}/capture`, { token: y.token })
ok(r.status === 200 && r.data.session.status === 'confirmed' && r.data.session.canWithdraw === true, 'paid session is confirmed and can still be called off', `${r.status} ${JSON.stringify(r.data)}`)
r = await call('POST', `/membership/sessions/${sid}/withdraw`, { token: far.token })
ok(r.status === 404, "another member cannot withdraw someone else's session", `${r.status}`)
r = await call('POST', `/membership/sessions/${sid}/withdraw`, { token: y.token })
ok(r.status === 200 && r.data.session.status === 'cancelled' && Boolean(r.data.session.withdrawnAt) && r.data.session.canWithdraw === false, 'withdrawing calls the session off and records it', `${r.status} ${JSON.stringify(r.data)}`)
ok(sql(`select (withdrawn_at is not null)||'|'||(refunded_at is null) from session_requests where id=${sid}`) === 'true|true', 'admin record shows the refund as still open')
r = await call('POST', `/membership/sessions/${sid}/withdraw`, { token: y.token })
ok(r.status === 409, 'it cannot be withdrawn twice', `${r.status}`)

// a session that already took place cannot be withdrawn from
r = await call('POST', '/membership/sessions', { token: y.token, body: { topic: 'Second request: how to build a weekly review routine that sticks.', availability: '' } })
const sid2 = r.data?.session?.id
await call('PATCH', `/session-requests/${sid2}`, { token: adm.token, body: { status: 'approved', price: 150 } })
r = await call('POST', `/membership/sessions/${sid2}/pay`, { token: y.token })
const orderId2 = new URL(r.data.approveUrl).searchParams.get('token')
await call('POST', `/__approve/orders/${orderId2}`, { base: MOCK, body: {} })
await call('POST', `/membership/sessions/${sid2}/capture`, { token: y.token })
await call('PATCH', `/session-requests/${sid2}`, { token: adm.token, body: { status: 'completed' } })
r = await call('POST', `/membership/sessions/${sid2}/withdraw`, { token: y.token })
ok(r.status === 409 && r.data.code === 'withdrawal_closed', 'a session that has taken place cannot be withdrawn from', `${r.status}`)

// ---------- founding-member price
ok(sql(`select membership_price||'|'||coalesce(membership_founding_member::text,'f') from users where id=${m.id}`) === `${Number(cfg.monthlyPrice)}|false`, 'a regular subscriber is stored with the regular price they pay', sql(`select membership_price||'|'||coalesce(membership_founding_member::text,'f') from users where id=${m.id}`))
ok(cfg.founding === null, 'without founding plans the regular price is offered', JSON.stringify(cfg.founding))
const regularPlans = { monthlyPlanId: cfg.paypal.monthlyPlanId, yearlyPlanId: cfg.paypal.yearlyPlanId }
r = await call('POST', '/globals/membership-config', { token: adm.token, body: { founding: { active: true, monthlyPrice: 12, yearlyPrice: 120 }, paypal: { ...regularPlans, foundingMonthlyPlanId: 'P-FMONTH', foundingYearlyPlanId: 'P-FYEAR' } } })
ok(r.status === 200, 'admin sets up the founding plans', `${r.status}`)
let fc = (await call('GET', '/membership/config')).data
ok(fc.monthlyPrice === 12 && fc.yearlyPrice === 120 && fc.paypal.monthlyPlanId === 'P-FMONTH' && fc.paypal.yearlyPlanId === 'P-FYEAR', 'while it is on, new members are offered the founding price and plans', JSON.stringify(fc))
ok(fc.founding?.regularMonthlyPrice === Number(cfg.monthlyPrice) && fc.founding?.regularYearlyPrice === Number(cfg.yearlyPrice), 'the regular price is shown next to it', JSON.stringify(fc.founding))
const fm = await register('contract-founding')
const subFm = `I-F1${run}`
await setSub(subFm, fm.id, 'P-FYEAR', 'ACTIVE', 365)
r = await call('POST', '/membership/paypal/activate', { token: fm.token, body: { subscriptionId: subFm, termsVersion: fc.termsVersion } })
ok(r.status === 200 && r.data.membership.plan === 'yearly', 'a founding member subscribes to the yearly founding plan', `${r.status} ${JSON.stringify(r.data)}`)
ok(sql(`select membership_price||'|'||membership_founding_member from users where id=${fm.id}`) === '120|true', 'the founding price is stored on the member', sql(`select membership_price||'|'||membership_founding_member from users where id=${fm.id}`))
r = await call('POST', '/globals/membership-config', { token: adm.token, body: { founding: { active: false } } })
fc = (await call('GET', '/membership/config')).data
ok(fc.founding === null && fc.monthlyPrice === Number(cfg.monthlyPrice) && fc.paypal.monthlyPlanId === cfg.paypal.monthlyPlanId, 'switched off, new members get the regular price and plans', JSON.stringify(fc))
const fm2 = await register('contract-founding-late')
const subFm2 = `I-F2${run}`
await setSub(subFm2, fm2.id, 'P-FMONTH')
r = await call('POST', '/membership/paypal/activate', { token: fm2.token, body: { subscriptionId: subFm2, termsVersion: fc.termsVersion } })
ok(r.status === 200 && sql(`select membership_price||'|'||membership_founding_member from users where id=${fm2.id}`) === '12|true', 'a founding subscription confirmed after the switch-off still counts at its own price', `${r.status}`)
await call('POST', '/membership/paypal/activate', { token: fm.token, body: { subscriptionId: subFm } })
ok(sql(`select membership_price from users where id=${fm.id}`) === '120', 'reloading the page does not change the stored price')

// ---------- cleanup
for (const x of [m, stranger, edge, y, far, mo, gone, fm, fm2, adm]) await call('DELETE', `/users/${x.id}`, { token: adm.token })
console.log(`\n${failures === 0 ? 'ALL PASSED' : failures + ' FAILED'}; users now: ${sql('select count(*) from users')}`)
