// Secretary in a real agentloft, with a stand-in for the model: from an address typed in Settings to verdicts, the instructions, a correction,
// and a model that goes away.

import { join } from 'node:path'
import { PLUGIN } from '../testkit/agentloft.mjs'
import { startModel } from '../testkit/model.mjs'
import { AxeBuilder, expect, freshProject, linkAndApprove, pluginDaemon, signInTrusted, test } from './agentloft.ts'
import type { Client, Daemon, PluginId, ProjectId } from './agentloft.ts'

const ID = 'bronos.secretary' as PluginId
const KEY = 'a-key-of-the-tests'
test.describe.configure({ mode: 'serial' })

let daemon: Daemon
let model: Awaited<ReturnType<typeof startModel>>
let client: Client
let project: ProjectId
let run = 0
// deno-lint-ignore no-explicit-any -- whatever Secretary answers
const sorting = async (method: string, args: object = {}): Promise<any> => {
  const { stdout } = await client.call('command.run', { run: ++run, name: 'sorting', argv: [method, JSON.stringify(args)], cwd: daemon.home, project })
  return JSON.parse(Buffer.from(stdout ?? '', 'base64').toString())
}
const groups = async () => Object.fromEntries((await sorting('snapshot')).items.map((v: { id: string; group: string; by: string }) => [v.id, `${v.group} ${v.by}`]))

test.beforeAll(async () => {
  model = await startModel(KEY)
  daemon = await pluginDaemon()
  client = await daemon.trusted()
  project = (await freshProject(daemon, client, 'harbor', 1)).project
  await linkAndApprove(daemon, join(PLUGIN, 'testkit/source'), [project])
  await linkAndApprove(daemon, PLUGIN, [project])
})
test.afterAll(async () => {
  await daemon?.stop()
  model?.stop()
})

test('from an address in Settings to a sorted list', async ({ context, page }) => {
  await expect.poll(async () => (await sorting('describe')).state?.state).toBe('setup')
  await signInTrusted(context, page, daemon)
  await page.goto(`${daemon.url}/settings/plugin/${ID}`)
  const desk = page.frameLocator('iframe')
  await expect(desk.getByText('Type the address of your model server')).toBeVisible()

  // The person leaves the `/v1` out.
  await page.getByLabel('Model server').fill(model.at)
  await page.getByRole('button', { name: 'Save…' }).click()
  await page.getByRole('dialog', { name: /Let Secretary use/ }).getByRole('button', { name: 'Allow and save' }).click()
  await expect(desk.getByText('does not take the API key')).toBeVisible()
  await page.getByLabel('API key').fill(KEY)
  await page.getByRole('button', { name: 'Save', exact: true }).first().click()
  // It looks again by itself once the key is saved.
  await expect(desk.getByText('stand-in')).toBeVisible()
  await desk.getByRole('button', { name: 'Test' }).click()
  await expect(desk.getByText(/It works: a made-up mail went to Now/)).toBeVisible()
  await expect.poll(groups).toEqual({ m1: 'now model', m2: 'rest model' })
  const { items } = await sorting('snapshot')
  expect(items.find((v: { id: string }) => v.id === 'm2')).toEqual({ source: 'test.mail', id: 'm2', rev: '1', group: 'rest', score: 5, line: 'A newsletter.', why: 'Newsletters', by: 'model', mark: 'would' })
  expect(model.asked.some((a) => a.user.includes('The full text of m1'))).toBe(true)
  expect(model.asked.some((a) => a.user.includes('Read long ago'))).toBe(false)
  await desk.getByLabel('Test mail').selectOption('off')
  await expect.poll(async () => (await sorting('snapshot')).items.some((v: { mark?: string }) => v.mark)).toBe(false)
  await desk.getByLabel('Test mail').selectOption('test')
})

test('the person’s own words, a correction, and earlier versions', async ({ context, page }) => {
  await signInTrusted(context, page, daemon)
  await page.goto(`${daemon.url}/settings/plugin/${ID}`)
  const desk = page.frameLocator('iframe')
  const text = desk.getByLabel('Your instructions')
  const before = await text.inputValue()
  // A page gets the keys only after a press in it.
  await text.click()
  await text.fill('# Groups\nurgent things')
  await desk.getByRole('button', { name: 'Save' }).click()
  await expect(desk.getByRole('alert')).toContainText('Line 2 is not')
  await expect(text).toHaveValue('# Groups\nurgent things')
  await text.fill(before.replace('- FYI:', '- Good to know:'))
  await desk.getByRole('button', { name: 'Save' }).click()
  await expect(desk.getByText('Saved.')).toBeVisible()
  expect((await sorting('describe')).groups.map((g: { name: string }) => g.name)).toEqual(['Now', 'Today', 'Good to know', 'Rest'])
  await desk.getByLabel('Earlier versions').selectOption({ index: 1 })
  await expect(text).toHaveValue(before)
  await expect(desk.getByText('Not saved yet')).toBeVisible()

  const m2 = { source: 'test.mail', id: 'm2', rev: '1' }
  expect(await sorting('wrong', { ...m2, rev: '0', group: 'now' })).toEqual({ refused: 'changed' })
  await sorting('wrong', { ...m2, group: 'good-to-know', note: 'I like this one' })
  expect(await groups()).toEqual({ m1: 'now model', m2: 'good-to-know person' })
  await expect(desk.getByText('Good to know, not Rest. “I like this one”')).toBeVisible()
  await expect(text).toHaveValue(before)
  await desk.getByRole('button', { name: 'Check again' }).click()
  await expect(desk.getByText('0 of 1 would be sorted as you said.')).toBeVisible()
  await page.screenshot({ path: 'e2e/test-results/settings.png', fullPage: true })
  const found = await new AxeBuilder({ page }).include('iframe').disableRules('page-has-heading-one').analyze()
  expect(found.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  await sorting('undo', m2)
  await expect.poll(groups).toEqual({ m1: 'now model', m2: 'rest model' })
  await expect(desk.getByText('I like this one')).toBeHidden()
})

test('a model that goes away: the groups stay, and it says so', async ({ context, page }) => {
  model.up = false
  await signInTrusted(context, page, daemon)
  await page.goto(`${daemon.url}/settings/plugin/${ID}`)
  const desk = page.frameLocator('iframe')
  await desk.getByRole('button', { name: 'Test' }).click()
  await expect(desk.getByText('The model does not work just now')).toBeVisible()
  expect((await sorting('describe')).state.state).toBe('error')
  expect(await groups()).toEqual({ m1: 'now model', m2: 'rest model' })
  model.up = true
  await desk.getByRole('button', { name: 'Test' }).click()
  await expect(desk.getByText(/It works/)).toBeVisible()
  // It stays there when the news of the state comes.
  await page.waitForTimeout(500)
  await expect(desk.getByText(/It works/)).toBeVisible()
  await expect.poll(async () => (await sorting('describe')).state.state).toBe('ok')
})
