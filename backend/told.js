// The verdicts as Inbox gets them (docs/plugins/inbox-sorting.md): pages of a numbered list, and events for what changed. What waits to be told
// becomes one event, always with the verdict as it is now; what could not be sent ends in a `sync`.

import { Latch } from './latch.js'

const PAGE = 200
const MOST_CHANGED = 100
/** agentloft lets a plugin send 50 events a second. Changes that come together are one. */
const TOGETHER_MS = 200
const AGAIN_MS = 1_000
const AGAIN_MAX_MS = 60_000

const keyOf = ({ source, id }) => `${source} ${id}`

export class Told {
  #emit
  #latch = new Latch()
  #stopped = false
  #all = new Map()
  /** Never below the time, so that a list of before a restart is an older one. */
  #list = Date.now()
  #state
  /** By project: { was, keys, sync, failed }. */
  #projects = new Map()

  /** @param {{ emit: (project: string, event: string, data: object) => Promise<unknown>, state: object }} o */
  constructor({ emit, state }) {
    this.#emit = emit
    this.#state = state
  }

  /** All verdicts as they are now; what differs is told. */
  set(verdicts) {
    const now = new Map(verdicts.map((v) => [keyOf(v), v]))
    const changed = [...now].filter(([k, v]) => JSON.stringify(this.#all.get(k)) !== JSON.stringify(v)).map(([k]) => k)
    for (const k of this.#all.keys()) if (!now.has(k)) changed.push(k)
    if (!changed.length) return
    this.#all = now
    // Two on: what is gone is told first, with the number between.
    this.#list = Math.max(this.#list + 2, Date.now())
    for (const p of this.#projects.values()) for (const k of changed) p.keys.add(k)
    this.#latch.wake()
  }

  /** The state, or something else that `describe` says, is another. */
  sync(state = this.#state) {
    this.#state = state
    for (const p of this.#projects.values()) p.sync = true
    this.#latch.wake()
  }

  get state() {
    return this.#state
  }

  on(ids) {
    for (const id of this.#projects.keys()) if (!ids.includes(id)) this.#projects.delete(id)
    for (const id of ids) if (!this.#projects.has(id)) this.#projects.set(id, { was: this.#list, keys: new Set(), sync: true, failed: 0 })
    this.#latch.wake()
  }

  page(after) {
    const [, list, from] = /^(\d{1,16})\.(\d{1,6})$/.exec(typeof after === 'string' ? after : '') ?? []
    const start = Number(list) === this.#list ? Number(from) : 0
    const end = start + PAGE
    const items = [...this.#all.values()].slice(start, end)
    return { list: this.#list, total: this.#all.size, items, ...(end < this.#all.size ? { next: `${this.#list}.${end}` } : {}), state: this.#state }
  }

  async run() {
    while (!this.#stopped) {
      const behind = [...this.#projects].filter(([, p]) => p.sync || p.keys.size)
      let again = 0
      for (const [id, p] of behind) if (!(await this.#tell(id, p))) again = Math.max(again, p.wait)
      if (this.#stopped) return
      if (again) await this.#latch.pause(again)
      else if (![...this.#projects.values()].some((p) => p.sync || p.keys.size)) await this.#latch.wait(AGAIN_MAX_MS)
      await this.#latch.pause(TOGETHER_MS)
    }
  }

  stop() {
    this.#stopped = true
    this.#latch.stop()
  }

  async #tell(id, p) {
    const { was, keys, sync } = p
    const list = this.#list
    const items = [...keys].flatMap((k) => this.#all.get(k) ?? [])
    const gone = [...keys].filter((k) => !this.#all.has(k)).map((k) => ({ source: k.slice(0, k.indexOf(' ')), id: k.slice(k.indexOf(' ') + 1) }))
    Object.assign(p, { was: list, keys: new Set(), sync: false })
    try {
      if (sync || keys.size > MOST_CHANGED) await this.#emit(id, 'sync', { list, state: this.#state })
      else {
        if (gone.length) await this.#emit(id, 'gone', { was, list: items.length ? list - 1 : list, items: gone })
        if (items.length) await this.#emit(id, 'items', { was: gone.length ? list - 1 : was, list, items })
      }
      p.failed = 0
      return true
    } catch (e) {
      p.sync = true
      p.wait = Math.max(Number(e?.retryMs) || 0, Math.min(AGAIN_MS * 2 ** p.failed, AGAIN_MAX_MS))
      p.failed = Math.min(p.failed + 1, 10)
      return false
    }
  }
}
