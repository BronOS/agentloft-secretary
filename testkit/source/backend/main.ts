// Three made-up mails, with their texts; and the command `sorting <method> [json]`, which asks Secretary as Inbox does.
import { definePlugin } from 'agentloft:plugin'
import type { Json } from 'agentloft:plugin'

const at = (hour: number) => `2026-12-28T${String(hour).padStart(2, '0')}:00:00.000Z`
const items = [
  { id: 'm1', rev: '1', title: 'Two open points', time: at(10), read: false, from: { name: 'Priya Nair', address: 'priya@harbor.example' }, to: 'direct' },
  { id: 'm2', rev: '1', title: 'What is new this week', time: at(7), read: false, from: { name: 'Cloud Weekly', address: 'news@weekly.example' } },
  { id: 'm3', rev: '1', title: 'Read long ago', time: at(6), read: true },
]
const state = { state: 'ok', text: '', at: at(11) }

export default definePlugin({
  activate(ctx) {
    ctx.services.provide('inbox-feed', {
      describe: () => ({ name: 'Test mail', scope: 'All', gives: 'items', can: ['content', 'setRead'] }),
      snapshot: () => ({ list: 1, total: 3, items, state }),
      content: (args: unknown) => ({ rev: '1', parts: [{ from: 'Somebody', time: at(7), text: `The full text of ${(args as { id: string }).id}` }] }),
      setRead: () => {
        throw new Error('nobody may ask for this')
      },
    })
    ctx.commands.register('sorting', async ({ argv, from }) => {
      const [method, args] = argv as [string, string?]
      const sorting = ctx.services.use('inbox-sorting', { project: from.project }) as unknown as Record<string, (a: Json) => Promise<Json>>
      try {
        return { stdout: JSON.stringify(await sorting[method]!(JSON.parse(args ?? '{}'))) }
      } catch (e) {
        const { code, reason } = e as { code?: string; reason?: string }
        return { stdout: JSON.stringify({ refused: reason ?? code }) }
      }
    })
  },
})
