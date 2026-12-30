// Secretary: gives each unread item of the sources a group, a line and a reason, by the person's instructions and with the model on their own
// server. Inbox shows it (docs/plugins/inbox-sorting.md). It marks nothing read: it only says what it would mark.
//
// The settings page (the view `desk`) asks with `view.request`, and is told `{ desk }` with `post`:
//
//   { do: 'look' }                       { desk }, as below; a model that did not answer is tried again
//   { do: 'save', text }                 { desk }, or { errors } and nothing is saved
//   { do: 'mark', source, mode }         { desk }: 'off' or 'test'
//   { do: 'check' }                      { desk }: looks at the corrections again
//   { do: 'forget', at }                 { desk }: one correction less
//   { do: 'test' }                       { desk, test: { group, ms } | { text } }
//
//   desk: { text, versions, groups, sources: [{ plugin, name, mode }], corrections, checking, checkedAt, state, model, takes, waiting }

import { AgentloftError, definePlugin } from 'agentloft:plugin'
import type { Ctx, From, Json, PluginId, ProjectId, ViewInstance } from 'agentloft:plugin'
import { read } from './instructions.js'
import { isId, isObject, line } from './items.js'
import { Keep } from './keep.js'
import { Latch } from './latch.js'
import { Model } from './model.js'
import { Sorter } from './sorter.js'
import { Sources } from './sources.js'
import { Told } from './told.js'

const DESK = 'desk'
const FEED = 'inbox-feed'
const SORTING = 'inbox-sorting'
/** Changes that come together are looked at once. */
const TOGETHER_MS = 100
const SETTLE_MS = 60_000

type Method = (args: Json, options?: object) => Promise<Json>
type Args = Record<string, unknown>

const refuse = (message: string, reason?: string) => new AgentloftError('refused', message, reason ? { reason } : undefined)
const isOwner = (from: From) => from.principal.kind === 'owner' && from.guest === undefined

let stop: (() => Promise<void>) | undefined

export default definePlugin({
  async activate(ctx: Ctx) {
    let pages: readonly ViewInstance[] = []
    const latch = new Latch()
    let stopped = false
    const keep = new Keep(ctx.storage.app)
    await keep.load()
    const sources = new Sources({
      collect: (project: string) => ctx.services.collect(FEED, { project: project as ProjectId }),
      call: (project: string, plugin: string, method: string, args: object, options: object) => {
        const feed = ctx.services.use(FEED, { project: project as ProjectId, to: plugin as PluginId }) as Record<string, Method>
        return feed[method]!(args as Json, options)
      },
      changed: () => {
        sorter.wake()
        latch.wake()
      },
    })
    const model = new Model((request, options) => ctx.net.server('server', request as { path: string }, options))
    const sorter = new Sorter({ keep, sources, model, changed: () => latch.wake() })
    await sorter.instruct(keep.text)
    const told = new Told({
      emit: (project, event, data) => ctx.services.emit(SORTING, event, data as Json, { project: project as ProjectId }),
      state: sorter.state,
    })

    const desk = () => ({
      text: keep.text,
      versions: keep.versions,
      groups: sorter.groups,
      sources: sources.all().filter((s) => s.about.can.includes('setRead')).map((s) => ({ plugin: s.plugin, name: s.about.name, mode: keep.marks[s.plugin as keyof typeof keep.marks] ?? 'test' })),
      corrections: keep.corrections.map(({ at, name, item, group, not, keep, note, right }) => ({ at, name, title: item.title, group, not, keep, note, right })),
      checking: sorter.checking,
      checkedAt: sorter.checkedAt,
      state: sorter.state,
      model: model.name,
      takes: sorter.takes,
      waiting: sorter.waiting,
    }) as unknown as Json

    /** All that is told without being asked. */
    let was = ''
    const run = async () => {
      let settled = 0
      while (!stopped) {
        await latch.wait(SETTLE_MS)
        if (stopped) return
        if (Date.now() - settled >= SETTLE_MS) {
          settled = Date.now()
          keep.settle(sources, settled)
        }
        told.set(sorter.verdicts())
        // The time of the last answer alone is no news.
        const now = JSON.stringify([sorter.state.state, sorter.state.text, sorter.groups])
        if (now !== was) told.sync(sorter.state)
        was = now
        for (const p of pages) if (isOwner(p.from)) p.post({ desk: desk() }).catch(() => {})
        await latch.pause(TOGETHER_MS)
      }
    }

    // ── For Inbox ──
    const guarded = (does: (args: Args) => unknown) => async (args: unknown, from: From) => {
      if (from.guest !== undefined || from.principal.kind === 'guest') throw refuse('The inbox is the owner’s alone.')
      return ((await does(isObject(args) ? (args as Args) : {})) ?? null) as Json
    }
    /** What Inbox itself asks for the person; an agent behind a call changes nothing here. */
    const act = (does: (args: { source: string; id: string; rev: string } & Args) => Promise<unknown>) => async (args: unknown, from: From) => {
      if (from.agent !== undefined) throw refuse('That is for the person to do.')
      return await guarded(async (a) => {
        if (!isId(a.source) || !isId(a.id) || !isId(a.rev, 100)) throw new AgentloftError('badParams', 'source, id and rev name an item')
        try {
          await does(a as { source: string; id: string; rev: string } & Args)
          // Whoever asks for the list next has it with this in it.
          told.set(sorter.verdicts())
        } catch (e) {
          const { reason, message } = e as { reason?: string; message: string }
          throw reason ? refuse(message, reason) : new AgentloftError('failed', 'It could not be kept.')
        }
      })(args, from)
    }
    ctx.services.provide(SORTING, {
      describe: guarded(() => ({ name: 'Secretary', groups: sorter.groups, state: sorter.state })),
      snapshot: guarded(({ after }) => ({ ...told.page(after), state: sorter.state })),
      wrong: act((a) => {
        if (!isId(a.group, 32)) throw new AgentloftError('badParams', 'group is one of the groups')
        return sorter.wrong({ source: a.source, id: a.id, rev: a.rev, group: a.group as string, note: line(a.note, 500), keep: a.keep === true })
      }),
      undo: act((a) => sorter.undo(a)),
      again: guarded(() => sorter.retry()),
    })
    ctx.services.on(FEED, (event, data, from) => {
      if (from.principal.kind === 'plugin' && from.project) sources.event(from.principal.plugin, from.project, event, data)
    })

    // ── The settings page ──
    ctx.views.onMessage(DESK, async (message: Json, page: ViewInstance) => {
      if (!isOwner(page.from)) throw refuse('These settings are the owner’s alone.')
      const m = (isObject(message) ? message : {}) as Args
      const changed = () => (latch.wake(), { desk: desk() })
      if (m.do === 'look') {
        if (sorter.state.state !== 'ok') sorter.retry()
        return { desk: desk() }
      }
      if (m.do === 'save' && typeof m.text === 'string') {
        const { errors } = read(m.text)
        if (errors.length) return { errors: errors.slice(0, 5) }
        await keep.saveText(m.text)
        await sorter.instruct(m.text)
        sorter.check()
        return changed()
      }
      if (m.do === 'mark' && isId(m.source) && (m.mode === 'off' || m.mode === 'test')) {
        await keep.saveMark(m.source as string, m.mode)
        return changed()
      }
      if (m.do === 'check') {
        sorter.check()
        return changed()
      }
      if (m.do === 'forget') {
        await keep.saveCorrections(keep.corrections.filter((c) => c.at !== m.at))
        return changed()
      }
      if (m.do === 'test') {
        try {
          const { answer, ms } = await sorter.test()
          const group = sorter.groups.find((g) => g.id === answer?.group)?.name
          return { desk: desk(), test: group ? { group, ms } : { text: 'The model answers, but not in the form Secretary asks for. Try another model.' } }
        } catch (e) {
          return { desk: desk(), test: { text: (e as Error).message } }
        }
      }
      throw new AgentloftError('badParams', 'Secretary does not know that.')
    })

    await ctx.settings.watch((values) => {
      model.use(values.model)
      sorter.retry()
    })
    await ctx.views.watch(DESK, (list) => {
      pages = list
      latch.wake()
    })
    await ctx.projects.watch((list) => {
      const ids = list.map((p) => p.id)
      sources.projects(ids)
      told.on(ids)
      latch.wake()
    })
    void sources.run()
    void sorter.run()
    void told.run()
    void run()
    stop = async () => {
      stopped = true
      sources.stop()
      sorter.stop()
      told.stop()
      latch.stop()
      await keep.saved()
    }
  },
  async deactivate() {
    await stop?.()
  },
})
