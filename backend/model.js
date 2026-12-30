// The person's model server, spoken to the OpenAI way through agentloft (`ctx.net.server`), which reaches the saved address and no other.
//
// What goes wrong is one of: `setup` (the person has to set something first), `down` (try later), `refused` (the server does not take it).
// The words are for the person and hold nothing of an item, an answer or the key.

import { isObject, line } from './items.js'

const ASK_MS = 120_000
const LOOK_MS = 10_000
const WORDS = 800

export class Trouble extends Error {
  /** @param {'setup' | 'down' | 'refused'} kind */
  constructor(kind, text) {
    super(text)
    this.kind = kind
  }
}

const json = (bytes) => {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

export class Model {
  #server
  #named = ''
  /** The first one the server has, when none is named. */
  #first = ''
  /** What stands before `chat/completions`: `v1/` when the person left it out of the address. */
  #under = ''
  /** What this server did not take, and is not sent again. */
  #without = new Set()

  /** @param {(request: { path: string, json?: object, bearer: string }, options: { timeoutMs: number }) => Promise<{ status: number, bytes: Uint8Array }>} server */
  constructor(server) {
    this.#server = server
  }

  /** The name in the settings, or none. Whatever was found out about the server is found out again. */
  use(name) {
    this.#named = typeof name === 'string' ? name.trim() : ''
    this.#first = ''
    this.#under = ''
    this.#without.clear()
  }

  get name() {
    return this.#named || this.#first
  }

  async #ask(path, body, timeoutMs) {
    try {
      const { status, bytes } = await this.#server({ path, ...(body ? { json: body } : {}), bearer: 'apiKey' }, { timeoutMs })
      return { status, body: json(bytes) }
    } catch (e) {
      if (e?.reason === 'notSet') throw new Trouble('setup', 'Type the address of your model server in Secretary’s settings.')
      if (e?.reason === 'ownPort') throw new Trouble('setup', 'The model server’s address is agentloft’s own. Type another one.')
      if (e?.reason === 'badKey') throw new Trouble('setup', 'The API key holds a character that no key has. Set it again.')
      if (e?.code === 'timeout') throw new Trouble('down', 'The model takes too long to answer.')
      throw new Trouble('down', 'The model server does not answer.')
    }
  }

  /** Finds out what the server has. @returns {Promise<string[]>} its models */
  async look() {
    let said = await this.#ask(`${this.#under}models`, null, LOOK_MS)
    if (said.status === 404 && !this.#under) {
      const under = await this.#ask('v1/models', null, LOOK_MS)
      if (under.status !== 404) [said, this.#under] = [under, 'v1/']
    }
    this.#check(said.status)
    const models = (Array.isArray(said.body?.data) ? said.body.data : []).map((m) => line(m?.id, 200)).filter(Boolean)
    if (said.status !== 200 || !isObject(said.body)) throw new Trouble('refused', 'What answers at that address is no model server.')
    this.#first = models[0] ?? ''
    if (!this.name) throw new Trouble('refused', 'The model server has no model loaded.')
    return models
  }

  #check(status) {
    if (status === 401 || status === 403) throw new Trouble('setup', 'The model server does not take the API key.')
    if (status === 429 || status >= 500) throw new Trouble('down', `The model server cannot answer just now (${status}).`)
  }

  /** @returns {Promise<string>} what the model wrote */
  async say(system, user, schema) {
    if (!this.name || !this.#first) await this.look()
    for (;;) {
      const extra = {
        response_format: { type: 'json_schema', json_schema: { name: 'verdict', strict: true, schema } },
        // A Qwen answers at once without its thoughts, and the groups are the same.
        chat_template_kwargs: { enable_thinking: false },
      }
      for (const key of this.#without) delete extra[key]
      const { status, body } = await this.#ask(`${this.#under}chat/completions`, {
        model: this.name,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        temperature: 0.2,
        max_tokens: WORDS,
        stream: false,
        ...extra,
      }, ASK_MS)
      this.#check(status)
      if (status === 200) return String(body?.choices?.[0]?.message?.content ?? '')
      // Servers differ in what they take beyond the common: the least known goes first.
      const less = ['chat_template_kwargs', 'response_format'].find((k) => !this.#without.has(k))
      if ((status === 400 || status === 422) && less) this.#without.add(less)
      else if (status === 404) throw new Trouble('setup', `The model server has no model “${this.name}”. Look at its name in Secretary’s settings.`)
      else throw new Trouble('refused', `The model server refuses the request (${status}).`)
    }
  }
}
