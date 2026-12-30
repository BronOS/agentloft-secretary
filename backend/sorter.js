// Judges the unread items, one after the other: the newest that has no verdict first, then those judged by other instructions, then the
// person's corrections that are to be looked at again.
//
// - An item is judged once for each `rev`, and again when the instructions are others. A person's correction stands for its `rev`.
// - The model only names a group and whether the instructions allow a mark. What that leads to is decided here.
// - Nothing here logs an item's text, the instructions or an answer.

import { answerFrom, schemaOf } from './answer.js'
import { read } from './instructions.js'
import { Latch } from './latch.js'
import { MOST_CORRECTIONS } from './keep.js'
import { Trouble } from './model.js'
import { PROMPT, systemOf, userOf } from './prompt.js'

const TEXT_MS = 60_000
/** An item whose text cannot be had, or whose answer makes no sense, is tried again after this, so often. */
const HOLD_MS = 60_000
const MOST_TRIES = 3
/** A model that does not answer is asked again after this, longer each time. */
const DOWN_MS = 5_000
const DOWN_MAX_MS = 60_000
const IDLE_MS = 60_000
const MOST_LIKE = 5
/** The answer's time is told as the middle one of so many. */
const TIMED = 9


const hash = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('')
const plain = ({ from, mine, time, text }) => ({ from: typeof from === 'string' ? from : '', mine: mine === true, time: typeof time === 'string' ? time : '', text })
const refusal = (reason, text) => Object.assign(new Error(text), { reason })

export class Sorter {
  #o
  #latch = new Latch()
  #stopped = false
  #groups = []
  #text = ''
  #basis = ''
  #trouble = null
  #failed = 0
  #notBefore = 0
  #answered = null
  /** By source, id and rev: { tries, until }. */
  #held = new Map()
  #times = []
  /** The model is asked one thing at a time, a test from the settings page too. */
  #turn = Promise.resolve()
  /** The corrections still to look at again. */
  #again = []
  /** What is judged now: a source and an id. */
  now = null
  checkedAt = null

  /** @param {{ keep: import('./keep.js').Keep, sources: import('./sources.js').Sources, model: import('./model.js').Model, changed: () => void }} o */
  constructor(o) {
    this.#o = o
  }

  get groups() {
    return this.#groups
  }

  /** As the contract has it. */
  get state() {
    const at = this.#answered === null ? null : new Date(this.#answered).toISOString()
    if (!this.#trouble) return { state: 'ok', text: '', at }
    return { state: this.#trouble.kind === 'setup' ? 'setup' : 'error', text: this.#trouble.message, at }
  }

  /** How long an answer takes, or null. */
  get takes() {
    return this.#times.length ? this.#times.toSorted((a, b) => a - b)[Math.floor(this.#times.length / 2)] : null
  }

  get checking() {
    return this.#again.length
  }

  /** The instructions are these now. */
  async instruct(text) {
    const { groups, text: said } = read(text)
    const basis = await hash(`${PROMPT}\n${said}`)
    if (basis !== this.#basis) this.#held.clear()
    Object.assign(this, { checkedAt: null })
    this.#groups = groups
    this.#text = said
    this.#basis = basis
    this.wake()
  }

  /** Something may be there to do. */
  wake() {
    this.#latch.wake()
  }

  /** Tries at once what waits. */
  retry() {
    this.#notBefore = 0
    this.#held.clear()
    this.wake()
  }

  /** Looks at the corrections again: does the model say now what the person said? */
  check() {
    this.#again = this.#o.keep.corrections.map((c) => c.at)
    this.wake()
  }

  /** Whether an item waits for a verdict that holds. */
  #open(source, item) {
    if (item.read === true) return false
    const v = this.#o.keep.verdict(source.plugin, item.id)
    return v?.rev !== item.rev || (v.by === 'model' && v.basis !== this.#basis)
  }

  /** How many items wait. */
  get waiting() {
    return this.#o.sources.all().flatMap((s) => s.items().filter((i) => this.#open(s, i))).length
  }

  #next(now) {
    let best
    for (const source of this.#o.sources.all()) {
      for (const item of source.items()) {
        if (!this.#open(source, item) || this.#held.get(`${source.plugin} ${item.id} ${item.rev}`)?.until > now) continue
        const fresh = this.#o.keep.verdict(source.plugin, item.id)?.rev !== item.rev
        if (!best || (fresh !== best.fresh ? fresh : item.time > best.item.time)) best = { source, item, fresh }
      }
    }
    return best
  }

  async run() {
    while (!this.#stopped) {
      const now = Date.now()
      const wait = this.#notBefore - now
      const job = wait > 0 || !this.#groups.length ? null : (this.#next(now) ?? (this.#again.length ? { again: this.#again[0] } : null))
      if (!job) {
        const until = [...this.#held.values()].map((h) => h.until - now).filter((ms) => ms > 0)
        await this.#latch.wait(Math.min(IDLE_MS, ...until, ...(wait > 0 ? [wait] : [])))
        continue
      }
      try {
        await (job.again ? this.#look(job.again) : this.#judge(job))
      } catch (e) {
        // An item that cannot be put into words holds up no other.
        if (job.item && !(e instanceof Trouble)) this.#hold(`${job.source.plugin} ${job.item.id} ${job.item.rev}`, HOLD_MS * 10)
        else this.#fail(e)
      }
      this.now = null
      if (!this.#stopped) this.#o.changed()
    }
  }

  stop() {
    this.#stopped = true
    this.#latch.stop()
  }

  #fail(e) {
    if (!(e instanceof Trouble)) e = new Trouble('down', 'Something went wrong in Secretary. It tries again.')
    this.#trouble = e
    this.#notBefore = Date.now() + Math.min(DOWN_MS * 2 ** this.#failed, DOWN_MAX_MS)
    this.#failed = Math.min(this.#failed + 1, 10)
  }

  /** Asks the model about one item. @returns the checked answer, or null for one that makes no sense */
  #ask(...args) {
    const ask = () => this.#askNow(...args)
    const said = this.#turn.then(ask)
    this.#turn = said.catch(() => {})
    return said
  }

  async #askNow(source, item, parts, cut, corrections, at = Date.now()) {
    const groups = this.#groups.map((g) => g.id)
    const user = userOf({ source, item, parts, cut, now: at, corrections })
    const from = Date.now()
    const said = await this.#o.model.say(systemOf(this.#text), user, schemaOf(groups))
    this.#times = [...this.#times, Date.now() - from].slice(-TIMED)
    this.#trouble = null
    this.#failed = 0
    this.#answered = Date.now()
    return answerFrom(said, groups)
  }

  /** What the person corrected before in items like this one: from the same sender, or in the same place. */
  #like(source, item, but) {
    const same = (c) => {
      const mine = item.from?.address?.toLowerCase()
      return c.source === source && c.at !== but && (mine ? c.item.from?.address?.toLowerCase() === mine : item.place !== undefined && c.item.place === item.place)
    }
    const there = (c) => this.#groups.some((g) => g.id === c.group)
    return this.#o.keep.corrections.filter((c) => same(c) && there(c)).slice(0, MOST_LIKE).map((c) => ({ ...c, title: c.item.title }))
  }

  #hold(key, ms) {
    const tries = (this.#held.get(key)?.tries ?? 0) + 1
    this.#held.set(key, { tries, until: Date.now() + ms })
    return tries
  }

  async #judge({ source, item }) {
    const key = `${source.plugin} ${item.id} ${item.rev}`
    const basis = this.#basis
    this.now = { source: source.plugin, id: item.id }
    this.#o.changed()
    let text = null
    if (source.about.can.includes('content')) {
      try {
        text = await source.ask('content', { id: item.id, rev: item.rev }, { timeoutMs: TEXT_MS })
        // It has another `rev` by now, or the person switched the full text off: the list will say.
        if (text === null && (this.#held.get(key)?.tries ?? 0) < 1) return void this.#hold(key, 5_000)
      } catch (e) {
        if (e?.code === 'limited') return void this.#held.set(key, { tries: this.#held.get(key)?.tries ?? 0, until: Date.now() + Math.max(Number(e.retryMs) || 0, 1_000) })
        if (this.#hold(key, HOLD_MS) < MOST_TRIES) return
      }
    }
    const parts = Array.isArray(text?.parts) ? text.parts.filter((p) => typeof p?.text === 'string').slice(0, 200).map(plain) : null
    const like = this.#like(source.plugin, item)
    const answer = (await this.#ask(source.about.name, item, parts, text?.cut, like)) ?? (await this.#ask(source.about.name, item, parts, text?.cut, like))
    if (!answer) return void this.#hold(key, HOLD_MS * 10)
    this.#held.delete(key)
    // The person was faster, or the instructions or the item are others by now.
    const before = this.#o.keep.verdict(source.plugin, item.id)
    if (basis !== this.#basis || source.item(item.id)?.rev !== item.rev || (before?.rev === item.rev && before.by === 'person')) return
    await this.#o.keep.put({ source: source.plugin, id: item.id, rev: item.rev, ...answer, by: 'model', basis }).catch(() => {})
  }

  async #look(at) {
    const c = this.#o.keep.corrections.find((x) => x.at === at)
    const basis = this.#basis
    if (c) {
      const answer = await this.#ask(c.name, c.item, null, false, this.#like(c.source, c.item, c.at), c.at)
      // Other instructions by now: it is still to be looked at.
      if (basis !== this.#basis) return
      const right = answer ? answer.group === c.group && !(c.keep && answer.mark) : null
      const now = this.#o.keep.corrections.map((x) => (x.at === at ? { ...x, right } : x))
      await this.#o.keep.saveCorrections(now).catch(() => {})
    }
    // Not taken before the answer: a model that is down is asked again.
    this.#again = this.#again.filter((x) => x !== at)
    if (!this.#again.length) this.checkedAt = Date.now()
  }

  /** The verdicts as Inbox gets them. */
  verdicts() {
    const first = this.#groups[0]?.id
    return this.#o.keep.verdicts().filter((v) => v.gone === undefined && this.#o.sources.get(v.source)).map((v) => {
      const source = this.#o.sources.get(v.source)
      const would = v.mark && v.group !== first && source.about.can.includes('setRead') && (this.#o.keep.marks[v.source] ?? 'test') === 'test'
      const { id, rev, group, score, line, why, due, by } = v
      return { source: v.source, id, rev, group, score, line, why, ...(due ? { due } : {}), by, ...(would ? { mark: 'would' } : {}) }
    })
  }

  #item(plugin, id, rev) {
    const source = this.#o.sources.get(plugin)
    const item = source?.item(id)
    if (!item) throw refusal('notFound', 'It is no longer in the list.')
    if (item.rev !== rev) throw refusal('changed', 'Something new came in it.')
    return { source, item }
  }

  /** The person says where it belongs. */
  async wrong({ source: plugin, id, rev, group, note = '', keep = false }) {
    const { source, item } = this.#item(plugin, id, rev)
    if (!this.#groups.some((g) => g.id === group)) throw refusal('noGroup', 'That group is not in the instructions any more.')
    const now = this.#o.keep.verdict(plugin, id)
    const was = now?.rev === rev ? (now.by === 'person' ? now.was : now) : undefined
    const at = Math.max(Date.now(), ...this.#o.keep.corrections.map((c) => c.at + 1))
    const old = was ?? { line: '', why: '', due: '', score: 50, mark: false }
    await this.#o.keep.put({ ...old, source: plugin, id, rev, group, by: 'person', mark: old.mark && !keep, basis: '', was })
    const { read: _, ...rest } = item
    const c = { at, source: plugin, name: source.about.name, id, item: { ...rest, read: false }, group, ...(was && was.group !== group ? { not: was.group } : {}), keep, note, right: null }
    await this.#o.keep.saveCorrections([c, ...this.#o.keep.corrections.filter((x) => x.source !== plugin || x.id !== id || x.item.rev !== rev)].slice(0, MOST_CORRECTIONS))
    this.#o.changed()
  }

  /** Takes the person's correction back. */
  async undo({ source: plugin, id, rev }) {
    this.#item(plugin, id, rev)
    const now = this.#o.keep.verdict(plugin, id)
    if (now?.rev !== rev || now.by !== 'person') throw refusal('nothing', 'There is nothing to undo.')
    // First what teaches the model: cut off between the two, Undo is still there to press.
    await this.#o.keep.saveCorrections(this.#o.keep.corrections.filter((x) => x.source !== plugin || x.id !== id || x.item.rev !== rev))
    // Without a verdict of before it is judged like a new one.
    await (now.was ? this.#o.keep.put(now.was) : this.#o.keep.drop(plugin, id))
    this.wake()
    this.#o.changed()
  }

  /** A made-up mail, to see that the model works. */
  async test() {
    const item = { id: 'test', rev: '1', title: 'Two open points before the release', time: new Date().toISOString(), read: false, from: { name: 'Priya Nair', address: 'priya@harbor.example' }, to: 'direct' }
    const text = 'Hi,\n\ntwo points are still open before I can sign off the release. Could you answer both by the end of today?\n\nPriya'
    const from = Date.now()
    try {
      const answer = await this.#ask('Gmail', item, [{ from: 'Priya Nair', time: item.time, text }], false, [])
      this.#notBefore = 0
      this.wake()
      return { answer, ms: Date.now() - from, model: this.#o.model.name }
    } catch (e) {
      this.#fail(e)
      throw this.#trouble
    } finally {
      this.#o.changed()
    }
  }
}


