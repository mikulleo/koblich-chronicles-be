// Attack-style checks of the access rules.
// Run through `pnpm test:membership` (tests/membership/run.sh), which starts a local backend
// on port 3100 and the stand-in PayPal on 3199 against the local docker database.
import { execSync } from 'node:child_process'

const ROOT = `http://localhost:${process.env.BE_PORT ?? 3100}`
const API = `${ROOT}/api`
const MOCK = `http://localhost:${process.env.MOCK_PORT ?? 3199}`
const run = Date.now().toString(36)
let failures = 0
const ok = (cond, label, extra = '') => {
  if (!cond) failures++
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : '  -> ' + extra}`)
}
const call = async (method, path, { token, body, base = API, headers = {} } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `JWT ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let data = null
  try { data = await res.json() } catch {}
  return { status: res.status, data }
}
const sql = (q) => execSync(`docker exec koblich_chronicles_postgres psql -U admin -d koblich_chronicles_db -tAc "${q}"`).toString().trim()
const register = async (name) => {
  const email = `${name}-${run}@example.test`
  await call('POST', '/users', { body: { name, email, password: 'Test-pass-123', country: 'CZ' } })
  const login = await call('POST', '/users/login', { body: { email, password: 'Test-pass-123' } })
  return { email, id: login.data.user.id, token: login.data.token }
}
const denied = (s) => s === 401 || s === 403

const u = await register('sec-user')
const adm = await register('sec-admin')
sql(`update users_roles set value='admin' where parent_id=${adm.id}`)
adm.token = (await call('POST', '/users/login', { body: { email: adm.email, password: 'Test-pass-123' } })).data.token

const ids = {
  trades: sql('select id from trades order by id limit 1'),
  charts: sql('select id from charts order by id limit 1'),
  tags: sql('select id from tags order by id limit 1'),
  tickers: sql('select id from tickers order by id limit 1'),
  media: sql('select id from media order by id limit 1'),
}
const before = sql("select md5(string_agg(t::text,'')) from (select * from tags order by id) t")

// ---------- writes to content: stranger and ordinary signed-in user
for (const [who, token] of [['a stranger', undefined], ['a signed-in user', u.token]]) {
  for (const c of ['trades', 'charts', 'tags', 'tickers', 'media', 'categories', 'pages', 'posts', 'donations', 'redirects', 'forms']) {
    let r = await call('POST', `/${c}`, { token, body: {} })
    // POST /donations is the custom route: it refuses anything without a real PayPal order (400)
    ok(denied(r.status) || (c === 'donations' && r.status === 400), `${who} cannot create ${c}`, `${r.status}`)
    const id = ids[c] ?? 99999999
    r = await call('PATCH', `/${c}/${id}`, { token, body: {} })
    ok(denied(r.status), `${who} cannot edit ${c}`, `${r.status}`)
    r = await call('DELETE', `/${c}/99999999`, { token })
    ok(denied(r.status), `${who} cannot delete ${c}`, `${r.status}`)
  }
  for (const g of ['header', 'footer', 'mindset-config', 'membership-config']) {
    const r = await call('POST', `/globals/${g}`, { token, body: {} })
    ok(denied(r.status), `${who} cannot change the ${g} settings`, `${r.status}`)
  }
  let r = await call('GET', '/globals/mindset-config', { token })
  ok(denied(r.status), `${who} cannot read the mindset settings`, `${r.status}`)
  r = await call('GET', '/donations/1', { token })
  ok(denied(r.status), `${who} cannot read a donation record`, `${r.status}`)
  r = await call('POST', '/graphql', { token, body: { query: '{ Donations { docs { id donor { email } } } }' } })
  ok(!r.data?.data?.Donations?.docs?.length, `${who} cannot list donor emails through GraphQL`, JSON.stringify(r.data).slice(0, 200))
  r = await call('GET', '/form-submissions', { token })
  ok(denied(r.status) || r.data?.docs?.length === 0, `${who} cannot read form submissions`, `${r.status}`)
  r = await call('POST', '/next/seed', { token, base: ROOT })
  ok(r.status === 403, `${who} cannot run the wipe-and-seed route`, `${r.status}`)
  r = await call('PATCH', `/trades/${ids.trades}/story/charts/${ids.charts}`, { token, body: { tradeStory: {} } })
  ok(denied(r.status), `${who} cannot rewrite a chart's trade story`, `${r.status}`)
  r = await call('POST', '/tickers/refresh-counts', { token, body: {} })
  ok(denied(r.status), `${who} cannot trigger ticker recounts`, `${r.status}`)
  r = await call('POST', `/charts/refresh-ticker-stats/${ids.tickers}`, { token })
  ok(denied(r.status), `${who} cannot trigger chart recounts`, `${r.status}`)
  r = await call('POST', '/trades/stats/refresh', { token })
  ok(denied(r.status), `${who} cannot reset the stats snapshot`, `${r.status}`)
}
let r = await call('POST', '/mental-check-ins/recalculate-analysis', { headers: { Authorization: 'Bearer undefined' } })
ok(r.status === 401, '"Bearer undefined" is not accepted as the cron secret', `${r.status}`)
r = await call('POST', '/next/seed', { token: adm.token, base: ROOT })
ok(r.status === 403, 'even an admin cannot seed unless ALLOW_SEED is set', `${r.status}`)
ok(before === sql("select md5(string_agg(t::text,'')) from (select * from tags order by id) t"), 'tags table is byte-for-byte unchanged after the attempts')

// ---------- the public site still reads everything it needs
for (const p of ['/trades?limit=1', '/charts?limit=1', '/tags?limit=1', '/tickers?limit=1', '/media?limit=1', '/trades/stats', '/trades/stats/periods', '/globals/header', '/membership/config', `/trades/${ids.trades}/story`, `/tickers/${ids.tickers}/charts`]) {
  r = await call('GET', p)
  ok(r.status === 200, `public can still read ${p}`, `${r.status}`)
}
r = await call('GET', '/users/me', { token: u.token })
ok(r.data?.user?.id === u.id, 'a signed-in user still gets their own profile')

// ---------- the admin can still work
r = await call('POST', '/tags', { token: adm.token, body: { name: `sec-test-${run}` } })
ok(r.status === 201, 'admin can create a tag', `${r.status} ${JSON.stringify(r.data).slice(0, 200)}`)
const tagId = r.data?.doc?.id
r = await call('PATCH', `/tags/${tagId}`, { token: adm.token, body: { name: `sec-test-${run}-b` } })
ok(r.status === 200, 'admin can edit a tag', `${r.status}`)
r = await call('DELETE', `/tags/${tagId}`, { token: adm.token })
ok(r.status === 200, 'admin can delete a tag', `${r.status}`)
r = await call('GET', '/donations?limit=1', { token: adm.token })
ok(r.status !== 403 && r.status !== 401, 'admin can open donations', `${r.status}`)
r = await call('GET', '/globals/mindset-config', { token: adm.token })
ok(r.status === 200, 'admin can read the mindset settings', `${r.status}`)
r = await call('POST', '/trades/stats/refresh', { token: adm.token })
ok(r.status === 200, 'admin (the import script) can reset the stats snapshot', `${r.status}`)
r = await call('POST', `/charts/refresh-ticker-stats/${ids.tickers}`, { token: adm.token })
ok(r.status === 200, 'admin can trigger chart recounts', `${r.status}`)

// ---------- donations are recorded from what PayPal says
const order = (id, status, value, extra = {}) => call('POST', `/__set/orders/${id}`, { base: MOCK, body: { status, purchase_units: [{ amount: { currency_code: 'USD', value }, ...(status === 'COMPLETED' ? { payments: { captures: [{ id: `CAP-${id}`, status: 'COMPLETED', amount: { currency_code: 'USD', value } }] } } : {}), ...extra }] } })
const don = `DON${run}`.toUpperCase()
await order(don, 'COMPLETED', '25.00')
r = await call('POST', '/donations', { body: { paymentId: don, amount: 9999, currency: 'EUR', status: 'completed', donorName: 'Test Donor', donorEmail: 'not-an-email', message: 'thanks' } })
ok(r.status === 200 && r.data?.status === 'completed', 'a paid donation is recorded as completed', `${r.status} ${JSON.stringify(r.data)}`)
ok(sql(`select amount||' '||currency||' '||status from donations where payment_id='${don}'`) === '25 USD completed', 'amount and currency come from PayPal, not from the browser', sql(`select amount||' '||currency||' '||status from donations where payment_id='${don}'`))
r = await call('POST', '/donations', { body: { paymentId: don } })
ok(sql(`select count(*) from donations where payment_id='${don}'`) === '1', 'the same order is never recorded twice')
r = await call('POST', '/donations', { body: { paymentId: `NOPE${run}` } })
ok(r.status === 404, 'an unknown PayPal order is refused', `${r.status}`)
r = await call('POST', '/donations', { body: { amount: 50, currency: 'USD' } })
ok(r.status === 400, 'a "donation" without a PayPal order is refused', `${r.status}`)
await order(`SES${run}`, 'COMPLETED', '100.00', { custom_id: 'session-12' })
r = await call('POST', '/donations', { body: { paymentId: `SES${run}` } })
ok(r.status === 400, 'a 1-on-1 payment cannot be recorded as a donation', `${r.status}`)
const mockOrders = (await call('GET', '/__orders', { base: MOCK })).data
ok(!mockOrders.some((o) => /^ORDER/.test(o.id)), 'the donation route no longer opens new PayPal orders')

// ---------- deleting an account that has gym / mindset data
const d = await register('sec-delete')
sql(`insert into discipline_rules (title, user_id, category, updated_at, created_at) values ('r', ${d.id}, (select enumlabel from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='enum_discipline_rules_category' limit 1)::enum_discipline_rules_category, now(), now())`)
sql(`insert into discipline_log (date, user_id, updated_at, created_at) values (now(), ${d.id}, now(), now())`)
sql(`insert into mental_check_ins (date, user_id, updated_at, created_at) values (now(), ${d.id}, now(), now())`)
sql(`insert into mindset_evaluations (date, user_id, updated_at, created_at) values (now(), ${d.id}, now(), now())`)
sql(`insert into mindset_journal (title, entry_type, date, user_id, updated_at, created_at) values ('j', (select enumlabel from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='enum_mindset_journal_entry_type' limit 1)::enum_mindset_journal_entry_type, now(), ${d.id}, now(), now())`)
sql(`insert into trade_submissions (user_id, ticker_symbol, entry_date, entry_price, initial_stop_loss, updated_at, created_at) values (${d.id}, 'TEST', now(), 10, 9, now(), now())`)
sql(`insert into gym_activity (user_id, ref_id, updated_at, created_at) values (${d.id}, 'sec-test-${run}', now(), now())`)
const owned = () => sql(`select (select count(*) from discipline_rules where user_id=${d.id})+(select count(*) from discipline_log where user_id=${d.id})+(select count(*) from mental_check_ins where user_id=${d.id})+(select count(*) from mindset_evaluations where user_id=${d.id})+(select count(*) from mindset_journal where user_id=${d.id})+(select count(*) from trade_submissions where user_id=${d.id})+(select count(*) from gym_activity where user_id=${d.id})`)
ok(owned() === '7', 'test account has data in all seven gym/mindset tables', owned())
r = await call('DELETE', `/users/${d.id}`, { token: d.token })
ok(r.status === 200, '"Delete account" works for a user with gym and mindset data', `${r.status} ${JSON.stringify(r.data).slice(0, 300)}`)
ok(sql(`select count(*) from users where id=${d.id}`) === '0' && owned() === '0', 'the account and all of its data are gone')
ok(sql(`select count(*) from mental_check_ins`) !== '0', "other people's data is untouched")

// ---------- cleanup
for (const x of [u, adm]) await call('DELETE', `/users/${x.id}`, { token: adm.token })
sql(`delete from donations where payment_id='${don}'`)
console.log(`\n${failures === 0 ? 'ALL PASSED' : failures + ' FAILED'}; users now: ${sql('select count(*) from users')}`)
