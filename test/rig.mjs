import { Keep } from '../backend/keep.js'
import { Model } from '../backend/model.js'
import { Sorter } from '../backend/sorter.js'

export const until = async (what, ms = 3_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await what()) return
    await new Promise((go) => setTimeout(go, 5))
  }
  throw new Error(`not in time: ${what}`)
}

export function store(kept = {}) {
  const all = new Map(Object.entries(kept))
  return {
    all,
    get: async (k) => (all.has(k) ? { value: structuredClone(all.get(k)) } : null),
    set: async (k, v) => void all.set(k, structuredClone(v)),
    delete: async (k) => void all.delete(k),
    list: async ({ prefix }) => ({ keys: [...all.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
  }
}

export const item = (id, more = {}) => ({ id, rev: `${id}-1`, title: `About ${id}`, time: '2026-12-28T10:00:00.000Z', read: false, from: { name: 'Mira', address: 'mira@harbor.example' }, ...more })

export function source(plugin, items, content) {
  const all = new Map(items.map((i) => [i.id, i]))
  return {
    plugin,
    sure: true,
    about: { name: plugin, can: ['setRead', ...(content ? ['content'] : [])] },
    all,
    asked: [],
    item: (id) => all.get(id),
    items: () => [...all.values()],
    async ask(method, args) {
      this.asked.push([method, args])
      return await content(args)
    },
  }
}

const bytes = (v) => new TextEncoder().encode(JSON.stringify(v))
export const verdict = (more = {}) => ({ group: 'today', score: 60, mark_read: false, summary: 'Mira asks', reason: 'asks me', due_text: '', ...more })

/** A model server: `answers(user, system)` is the verdict, or a text, or a status. */
export function server(answers) {
  const sent = []
  const ask = async ({ path, json }) => {
    sent.push({ path, json })
    if (path === 'models') return { status: 200, bytes: bytes({ data: [{ id: 'qwen' }] }) }
    const said = await answers(json?.messages?.[1].content, json?.messages?.[0].content, json)
    if (typeof said === 'number') return { status: said, bytes: bytes({}) }
    return { status: 200, bytes: bytes({ choices: [{ message: { content: typeof said === 'string' ? said : JSON.stringify(said) } }] }) }
  }
  return { sent, ask, chats: () => sent.filter((s) => s.path.endsWith('completions')) }
}

export async function sorter(list, answers, { text, kept } = {}) {
  const kept_ = store(kept)
  const keep = new Keep(kept_)
  await keep.load()
  if (text) await keep.saveText(text)
  const at = server(answers)
  const model = new Model(at.ask)
  const sources = { sure: true, all: () => list, get: (p) => list.find((s) => s.plugin === p) }
  const s = new Sorter({ keep, sources, model, changed() {} })
  await s.instruct(keep.text)
  void s.run()
  return { s, keep, at, store: kept_, sources, stop: () => s.stop() }
}
