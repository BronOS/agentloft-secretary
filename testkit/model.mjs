// A model server's stand-in: it sorts by a few words, and keeps what it was asked.

import { createServer } from 'node:http'

export async function startModel(key = '') {
  const model = { asked: /** @type {{ system: string, user: string }[]} */ ([]), up: true, at: '', stop: () => server.close() }
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const say = (status, v) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(v))
    if (!req.url?.startsWith('/v1/')) return say(404, {})
    if (key && req.headers.authorization !== `Bearer ${key}`) return say(401, {})
    if (!model.up) return say(503, {})
    if (req.url === '/v1/models') return say(200, { data: [{ id: 'stand-in' }] })
    if (req.url !== '/v1/chat/completions') return say(404, {})
    const [system, user] = JSON.parse(body).messages.map((m) => m.content)
    model.asked.push({ system, user })
    const urgent = /open points/i.test(user)
    const news = urgent ? { group: 'now', score: 90, mark_read: false, summary: 'Priya needs two answers.', reason: 'blocks others', due_text: 'today' } : { group: 'rest', score: 5, mark_read: true, summary: 'A newsletter.', reason: 'newsletters', due_text: '' }
    say(200, { choices: [{ message: { content: JSON.stringify(news) } }] })
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(null)))
  model.at = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`
  return model
}
