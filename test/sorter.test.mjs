import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Keep } from '../backend/keep.js'
import { item, sorter, source, store, until, verdict } from './rig.mjs'

const parts = (text) => ({ rev: 'x', parts: [{ from: 'Mira', text }] })
const titleOf = (user) => /^Title: About (.*)$/m.exec(user)?.[1]

test('unread items are judged, the newest first, each once; read ones never', async () => {
  const gmail = source('gmail', [item('old', { time: '2026-12-27T10:00:00.000Z' }), item('new'), item('seen', { read: true })], () => parts('the full text'))
  const r = await sorter([gmail], () => verdict({ mark_read: true }))
  await until(() => r.keep.verdicts().length === 2)
  assert.deepEqual(r.at.chats().map((c) => titleOf(c.json.messages[1].content)), ['new', 'old'])
  assert.match(r.at.chats()[0].json.messages[1].content, /the full text/)
  assert.deepEqual(r.s.verdicts()[0], { source: 'gmail', id: 'new', rev: 'new-1', group: 'today', score: 60, line: 'Mira asks', why: 'Asks me', by: 'model', mark: 'would' })
  r.s.wake()
  await new Promise((go) => setTimeout(go, 30))
  assert.equal(r.at.chats().length, 2)
  assert.ok(![...r.store.all.values()].some((v) => JSON.stringify(v).includes('the full text')), 'a full text is never kept')
  gmail.all.set('new', item('new', { rev: 'new-2' }))
  r.s.wake()
  await until(() => r.at.chats().length === 3)
  await r.stop()
  const again = new Keep(r.store)
  await again.load()
  assert.equal(again.verdict('gmail', 'new').rev, 'new-2', 'kept over a restart')
})

test('what would be marked read: not in the first group, not when it is off, and only where a source can', async () => {
  const gmail = source('gmail', [item('a'), item('b')], () => parts('x'))
  const r = await sorter([gmail], (u) => verdict({ mark_read: true, group: titleOf(u) === 'a' ? 'now' : 'rest' }))
  const marks = () => Object.fromEntries(r.s.verdicts().map((v) => [v.id, v.mark]))
  await until(() => r.keep.verdicts().length === 2)
  assert.deepEqual(marks(), { a: undefined, b: 'would' })
  await r.keep.saveMark('gmail', 'off')
  assert.deepEqual(marks(), { a: undefined, b: undefined })
  await r.keep.saveMark('gmail', 'test')
  gmail.about.can = ['content']
  assert.deepEqual(marks(), { a: undefined, b: undefined })
  assert.ok(!gmail.asked.some(([method]) => method !== 'content'), 'it asks a source for texts alone')
  await r.stop()
})

test('a correction stands at once, teaches, is checked again, and can be taken back', async () => {
  const gmail = source('gmail', [item('a')], () => parts('x'))
  let says = 'rest'
  const r = await sorter([gmail], () => verdict({ group: says, mark_read: true }))
  await until(() => r.keep.verdicts().length === 1)
  const a = { source: 'gmail', id: 'a', rev: 'a-1' }
  await assert.rejects(r.s.wrong({ ...a, rev: 'a-0', group: 'now' }), { reason: 'changed' })
  await assert.rejects(r.s.wrong({ ...a, id: 'z', group: 'now' }), { reason: 'notFound' })
  await assert.rejects(r.s.wrong({ ...a, group: 'nope' }), { reason: 'noGroup' })
  await assert.rejects(r.s.undo(a), { reason: 'nothing' })
  await r.s.wrong({ ...a, group: 'today', note: 'She is my lead', keep: true })
  assert.deepEqual(r.s.verdicts().map((v) => [v.group, v.by, v.mark, v.line]), [['today', 'person', undefined, 'Mira asks']])

  gmail.all.set('b', item('b'))
  gmail.all.set('c', item('c', { from: { address: 'other@harbor.example' } }))
  r.s.wake()
  await until(() => r.keep.verdicts().length === 3)
  const asked = (id) => r.at.chats().find((c) => titleOf(c.json.messages[1].content) === id).json.messages[1].content
  assert.match(asked('b'), /"About a" belongs in today, not in rest, and may not be marked read\. The person's words: She is my lead/)
  assert.doesNotMatch(asked('c'), /belongs in/)

  r.s.check()
  await until(() => r.s.checkedAt)
  assert.equal(r.keep.corrections[0].right, false)
  const last = r.at.chats().at(-1).json.messages[1].content
  assert.doesNotMatch(last, /belongs in/, 'a correction is not checked with itself')
  says = 'today'
  await r.s.instruct(`${r.keep.text}\n- more`)
  r.s.check()
  await until(() => r.s.checkedAt)
  assert.equal(r.keep.corrections[0].right, false, 'the mark is still said')
  assert.equal(r.s.verdicts().find((v) => v.id === 'a').by, 'person', 'other instructions do not touch it')

  await r.s.undo(a)
  assert.equal(r.keep.corrections.length, 0)
  await until(() => r.s.verdicts().find((v) => v.id === 'a')?.group === 'today' && r.s.waiting === 0)
  assert.equal(r.s.verdicts().find((v) => v.id === 'a').by, 'model')
  await r.stop()
})

test('one corrected before it was judged, and taken back, is judged', async () => {
  let go
  const held = new Promise((done) => (go = done))
  const r = await sorter([source('gmail', [item('a')], () => parts('x'))], async () => (await held, verdict({ group: 'fyi' })))
  const a = { source: 'gmail', id: 'a', rev: 'a-1' }
  await until(() => r.at.chats().length === 1)
  await r.s.wrong({ ...a, group: 'now' })
  go()
  await until(() => !r.s.now)
  assert.equal(r.s.verdicts()[0].group, 'now', 'the model does not write over the person')
  await r.s.undo(a)
  await until(() => r.s.verdicts()[0]?.group === 'fyi')
  await r.stop()
})

test('other instructions judge the unread ones again, and the old group stays meanwhile', async () => {
  const r = await sorter([source('gmail', [item('a')], () => parts('x'))], (_u, system) => verdict({ group: system.includes('- urgent:') ? 'urgent' : 'fyi' }))
  await until(() => r.keep.verdicts().length === 1)
  await r.s.instruct('# Groups\n- Urgent: x\n- FYI: y')
  assert.equal(r.s.verdicts()[0].group, 'fyi')
  await until(() => r.s.verdicts()[0].group === 'urgent')
  await r.stop()
})

test('a model that is down says so, keeps what there is, and is asked again', async () => {
  let up = false
  const r = await sorter([source('gmail', [item('a')], () => parts('x'))], () => (up ? verdict() : 503))
  await until(() => r.s.state.state === 'error')
  assert.equal(r.s.waiting, 1)
  up = true
  const { ms, answer } = await r.s.test()
  assert.ok(ms >= 0 && answer.group === 'today')
  await until(() => r.keep.verdicts().length === 1)
  assert.equal(r.s.state.state, 'ok')
  await r.stop()
})

test('a text that cannot be had: waits when told to, and one without a text goes by its first words', async () => {
  let calls = 0
  const busy = source('busy', [item('a')], () => { if (!calls++) throw Object.assign(new Error(), { code: 'limited', retryMs: 1 }); return parts('later') })
  const bare = source('bare', [item('b', { preview: 'the first words' })])
  const r = await sorter([busy, bare], () => verdict())
  await until(() => r.keep.verdicts().length === 2)
  assert.ok(r.at.chats().some((c) => /later/.test(c.json.messages[1].content)))
  assert.ok(r.at.chats().some((c) => /the first words/.test(c.json.messages[1].content)))
  await r.stop()
})

test('an answer that makes no sense is asked for twice and then left', async () => {
  const r = await sorter([source('gmail', [item('a'), item('b')])], (u) => (titleOf(u) === 'a' ? 'I cannot' : verdict()))
  await until(() => r.keep.verdicts().length === 1)
  await until(() => r.at.chats().length === 3)
  assert.equal(r.s.state.state, 'ok')
  assert.equal(r.s.waiting, 1)
  await r.stop()
})

test('what a source that is gone had stays for a week', async () => {
  const v = { source: 'gmail', id: 'a', rev: '1', group: 'now', score: 1, line: '', why: '', due: '', by: 'model' }
  const keep = new Keep(store({ 'verdicts/gmail/1': { a: v } }))
  await keep.load()
  const none = { sure: true, get: () => undefined }
  keep.settle(none, 1_000)
  keep.settle({ ...none, sure: false }, 1e12)
  assert.equal(keep.verdicts().length, 1)
  keep.settle(none, 1_000 + 8 * 24 * 3_600_000)
  assert.equal(keep.verdicts().length, 0)
})

test('earlier instructions are kept, ten of them', async () => {
  const keep = new Keep(store())
  for (let i = 0; i < 13; i++) await keep.saveText(`# Groups\n- g${i}: x`)
  assert.deepEqual([keep.versions.length, keep.versions[0].text], [10, '# Groups\n- g11: x'])
})

test('an answer about an item that changed meanwhile is dropped, whatever the person said of the new one', async () => {
  const gmail = source('gmail', [item('a')], () => parts('x'))
  let go
  const held = new Promise((done) => (go = done))
  const r = await sorter([gmail], async () => (await held, verdict({ group: 'rest' })))
  await until(() => r.at.chats().length === 1)
  gmail.all.set('a', item('a', { rev: 'a-2' }))
  await r.s.wrong({ source: 'gmail', id: 'a', rev: 'a-2', group: 'now' })
  go()
  await until(() => !r.s.now)
  assert.deepEqual(r.s.verdicts().map((v) => [v.rev, v.group, v.by]), [['a-2', 'now', 'person']])
  await r.stop()
})

test('a text that is not as the contract says holds up nobody', async () => {
  const bad = source('gmail', [item('a', { time: '2026-12-28T12:00:00.000Z' }), item('b')], () => ({ parts: [{ text: 'x', time: { toString: null }, from: 7 }] }))
  const r = await sorter([bad], () => verdict())
  await until(() => r.keep.verdicts().length === 2)
  await r.stop()
})

test('instructions saved during a check: every correction is looked at with the new ones', async () => {
  const r = await sorter([source('gmail', [item('a')], () => parts('x'))], async (_u, system) => {
    await new Promise((go) => setTimeout(go, 20))
    return verdict({ group: system.includes('more') ? 'now' : 'rest' })
  })
  await until(() => r.keep.verdicts().length === 1)
  await r.s.wrong({ source: 'gmail', id: 'a', rev: 'a-1', group: 'now' })
  const before = r.at.chats().length
  r.s.check()
  await until(() => r.at.chats().length > before)
  await r.s.instruct(`${r.keep.text}\n- more`)
  r.s.check()
  await until(() => r.s.checkedAt)
  assert.equal(r.keep.corrections[0].right, true)
  await r.stop()
})

test('a test from the settings page waits for its turn', async () => {
  let [now, most] = [0, 0]
  const r = await sorter([source('gmail', [item('a')], () => parts('x'))], async () => {
    most = Math.max(most, ++now)
    await new Promise((go) => setTimeout(go, 20))
    now--
    return verdict()
  })
  await until(() => r.at.chats().length === 1)
  await r.s.test()
  await until(() => r.keep.verdicts().length === 1)
  assert.equal(most, 1)
  await r.stop()
})

test('what could not be written is written later, and an empty part is no key', async () => {
  const kept = store()
  const keep = new Keep(kept)
  await keep.load()
  const set = kept.set
  kept.set = () => Promise.reject(new Error('full'))
  await assert.rejects(keep.put({ source: 'gmail', id: 'a', rev: '1', group: 'now', score: 1, line: '', why: '', due: '', by: 'model' }))
  kept.set = set
  keep.settle({ sure: false, get: () => undefined }, 1)
  await keep.saved()
  assert.equal(kept.all.size, 1)
  await keep.drop('gmail', 'a')
  assert.equal(kept.all.size, 0)
})
