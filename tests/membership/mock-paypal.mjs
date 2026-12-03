// Stand-in for the PayPal REST API, for local testing of the membership flows.
import http from 'node:http'

const subs = new Map()
const orders = new Map()
let orderSeq = 1

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(body === undefined ? '' : JSON.stringify(body))
}
const readJson = (req) =>
  new Promise((resolve) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}) } catch { resolve({}) }
    })
  })

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const p = url.pathname
    const body = req.method === 'POST' ? await readJson(req) : {}
    console.log(req.method, p)
    let m

    if (p === '/v1/oauth2/token') return send(res, 200, { access_token: 'mock-token', expires_in: 3600 })

    // test controls
    if ((m = p.match(/^\/__set\/subscriptions\/([^/]+)$/))) { subs.set(m[1], { id: m[1], ...body }); return send(res, 200, subs.get(m[1])) }
    if ((m = p.match(/^\/__approve\/orders\/([^/]+)$/))) { const o = orders.get(m[1]); if (!o) return send(res, 404, {}); o.status = 'APPROVED'; return send(res, 200, o) }
    if ((m = p.match(/^\/__set\/orders\/([^/]+)$/))) { orders.set(m[1], { id: m[1], ...body }); return send(res, 200, orders.get(m[1])) }
    if (p === '/__orders') return send(res, 200, [...orders.values()])

    if ((m = p.match(/^\/v1\/billing\/subscriptions\/([^/]+)$/)) && req.method === 'GET') {
      const s = subs.get(m[1]); return s ? send(res, 200, s) : send(res, 404, { name: 'RESOURCE_NOT_FOUND' })
    }
    // payments of a subscription: whatever the test put into `transactions` with __set
    if ((m = p.match(/^\/v1\/billing\/subscriptions\/([^/]+)\/transactions$/)) && req.method === 'GET') {
      const s = subs.get(m[1]); if (!s) return send(res, 404, {})
      return send(res, 200, { transactions: s.transactions ?? [] })
    }
    if ((m = p.match(/^\/v1\/billing\/subscriptions\/([^/]+)\/cancel$/))) {
      const s = subs.get(m[1]); if (!s) return send(res, 404, {})
      s.status = 'CANCELLED'; delete s.billing_info?.next_billing_time; res.writeHead(204); return res.end()
    }
    if (p === '/v2/checkout/orders' && req.method === 'POST') {
      const id = `ORDER${orderSeq++}`
      const o = { id, status: 'CREATED', purchase_units: body.purchase_units, links: [{ rel: 'approve', href: `https://paypal.test/checkoutnow?token=${id}` }], _ctx: body.application_context }
      orders.set(id, o); return send(res, 201, o)
    }
    if ((m = p.match(/^\/v2\/checkout\/orders\/([^/]+)$/)) && req.method === 'GET') {
      const o = orders.get(m[1]); return o ? send(res, 200, o) : send(res, 404, {})
    }
    if ((m = p.match(/^\/v2\/checkout\/orders\/([^/]+)\/capture$/))) {
      const o = orders.get(m[1]); if (!o) return send(res, 404, {})
      if (o.status !== 'APPROVED') return send(res, 422, { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: o.status === 'COMPLETED' ? 'ORDER_ALREADY_CAPTURED' : 'ORDER_NOT_APPROVED' }] })
      o.status = 'COMPLETED'
      const u = o.purchase_units[0]
      u.payments = { captures: [{ id: 'CAP1', status: 'COMPLETED', custom_id: u.custom_id, amount: u.amount }] }
      return send(res, 201, o)
    }
    send(res, 404, { error: 'mock: no route' })
  })
  .listen(Number(process.env.MOCK_PORT ?? 3199), () => console.log(`mock paypal on ${process.env.MOCK_PORT ?? 3199}`))
