// What Secretary keeps: the instructions with their earlier versions, the verdicts, the person's corrections, and what may be marked read.
//
// Of an item it keeps what the source's list has (its title and first words) and what the model wrote about it. A full text is never kept.

import { isId, isObject, itemFrom, line } from './items.js'
import { DEFAULT_TEXT, MOST } from './instructions.js'

const MOST_VERSIONS = 10
export const MOST_CORRECTIONS = 50
/** The verdicts lie under so many keys for a source, so that one more writes a small part of them. */
const PARTS = 16
/** An item may leave a list and come back, with a source that was signed out above all. */
const GONE_MS = 7 * 24 * 60 * 60_000

const partOf = (id) => {
  let n = 0
  for (let i = 0; i < id.length; i++) n = (n * 31 + id.charCodeAt(i)) >>> 0
  return n % PARTS
}
const isText = (v) => typeof v === 'string'

function verdictFrom(v) {
  if (!isObject(v) || !isId(v.source) || !isId(v.id) || !isId(v.rev, 100) || !isId(v.group, 32) || !Number.isFinite(v.score)) return null
  const { source, id, rev, group, score } = v
  const more = { basis: isText(v.basis) ? v.basis : '', gone: Number.isFinite(v.gone) ? v.gone : undefined, was: verdictFrom(v.was) ?? undefined }
  return { source, id, rev, group, score, line: line(v.line, 200), why: line(v.why, 160), due: line(v.due, 80), by: v.by === 'person' ? 'person' : 'model', mark: v.mark === true, ...more }
}

export class Keep {
  #store
  #saved = Promise.resolve()
  /** Parts that could not be written: [source, part] by key. `settle` tries again. */
  #unsaved = new Map()
  /** By source and id. */
  #verdicts = new Map()
  text = DEFAULT_TEXT
  /** The earlier ones, the newest first: { at, text }. */
  versions = []
  /** { at, source, name, item, group, not, keep, note, right }. `right`: what the last check said, or null. The newest first. */
  corrections = []
  /** By source: 'off' or 'test'. */
  marks = {}

  constructor(store) {
    this.#store = store
  }

  /** It fails when the storage does: taken for empty, the next save would write over it. */
  async load() {
    const get = async (key) => (await this.#store.get(key))?.value
    const said = await get('instructions')
    if (isObject(said) && isText(said.text)) this.text = said.text
    if (isObject(said) && Array.isArray(said.versions)) this.versions = said.versions.filter((v) => isObject(v) && isText(v.text)).slice(0, MOST_VERSIONS)
    const corrections = await get('corrections')
    for (const c of Array.isArray(corrections) ? corrections : []) {
      const item = itemFrom(c?.item)
      if (item && isId(c.source) && isId(c.group, 32)) this.corrections.push({ ...c, item })
    }
    const marks = await get('marks')
    if (isObject(marks)) for (const [k, v] of Object.entries(marks)) if (v === 'off' || v === 'test') this.marks[k] = v
    /** @type {string | undefined} */
    let after
    do {
      const { keys, next } = await this.#store.list({ prefix: 'verdicts/', ...(after ? { after } : {}) })
      for (const { key } of keys) for (const v of Object.values((await get(key)) ?? {})) this.#take(verdictFrom(v))
      after = next
    } while (after)
  }

  #take(v) {
    if (v) this.#verdicts.set(`${v.source} ${v.id}`, v)
  }

  verdict(source, id) {
    return this.#verdicts.get(`${source} ${id}`)
  }

  verdicts() {
    return [...this.#verdicts.values()]
  }

  put(v) {
    this.#take(v)
    return this.#part(v.source, partOf(v.id))
  }

  drop(source, id) {
    this.#verdicts.delete(`${source} ${id}`)
    return this.#part(source, partOf(id))
  }

  /** Forgets what is long gone. `sources`: those that are on, by plugin. A list that was not read lately does not say that an item is gone. */
  settle(sources, now) {
    const parts = new Map(this.#unsaved)
    for (const [key, v] of this.#verdicts) {
      const source = sources.get(v.source)
      const there = source?.item(v.id) !== undefined
      const missing = !there && (source ? source.sure : sources.sure)
      if (missing && now - v.gone > GONE_MS) this.#verdicts.delete(key)
      else if (missing && v.gone === undefined) this.#verdicts.set(key, { ...v, gone: now })
      else if (there && v.gone !== undefined) this.#verdicts.set(key, { ...v, gone: undefined })
      else continue
      parts.set(`${v.source} ${partOf(v.id)}`, [v.source, partOf(v.id)])
    }
    for (const [source, part] of parts.values()) this.#part(source, part).catch(() => {})
  }

  #part(source, part) {
    const all = () => Object.fromEntries([...this.#verdicts.values()].filter((v) => v.source === source && partOf(v.id) === part).map((v) => [v.id, v]))
    const key = `${source} ${part}`
    this.#unsaved.set(key, [source, part])
    return this.#save(`verdicts/${source}/${part}`, all).then(() => void this.#unsaved.delete(key))
  }

  saveText(text) {
    if (text !== this.text) this.versions = [{ at: Date.now(), text: this.text }, ...this.versions.filter((v) => v.text !== text)].slice(0, MOST_VERSIONS)
    this.text = text.slice(0, MOST)
    return this.#save('instructions', () => ({ text: this.text, versions: this.versions }))
  }

  saveCorrections(list) {
    this.corrections = list.slice(0, MOST_CORRECTIONS)
    return this.#save('corrections', () => this.corrections)
  }

  saveMark(source, mode) {
    this.marks[source] = mode
    return this.#save('marks', () => this.marks)
  }

  /** Until all is written. */
  saved() {
    return this.#saved.catch(() => {})
  }

  /** One after the other, each with what is so when its turn comes. */
  #save(key, value) {
    const save = () => {
      const now = JSON.parse(JSON.stringify(value()))
      // An empty part would still count among the keys a plugin may have.
      return isObject(now) && !Object.keys(now).length ? this.#store.delete(key) : this.#store.set(key, now)
    }
    return (this.#saved = this.#saved.then(save, save))
  }
}
