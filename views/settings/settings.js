// The settings page's own part: the instructions, what may be marked read, the corrections and a test of the model. It shows what the backend
// says (`desk`, backend/main.ts). The text of an item is put in as text only.

import { view } from '/sdk/1/view.js'
import { correctionWords, modelWords, rightWords, testWords } from './words.js'

const $ = (id) => document.getElementById(id)
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props)
  e.append(...kids)
  return e
}

let desk
/** The text as it was last saved. */
let kept
/** The person typed since: nothing that comes writes over it. */
let typed = false
/** What a test said, until something else is to be said. */
let tested = ''
let testedAt

function draw(now) {
  const text = $('text')
  if (!typed) text.value = now.text
  kept = now.text
  typed = text.value !== kept
  desk = now
  const { name, says } = modelWords(now)
  const state = now.state.state + now.state.text
  if (testedAt !== undefined && state !== testedAt) tested = ''
  testedAt = state
  $('model').textContent = name
  $('says').textContent = tested || says
  drawText()

  $('earlier').hidden = !now.versions.length
  const at = (v) => new Date(v.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
  same($('versions'), now.versions.map((v) => v.at), () => [el('option', { value: '', textContent: 'Look at one…' }), ...now.versions.map((v, i) => el('option', { value: i, textContent: at(v) }))])

  $('marking').hidden = !now.sources.length
  same($('marks'), now.sources, () => now.sources.map(mark))

  $('right').textContent = rightWords(now)
  $('check').hidden = !now.corrections.length
  $('check').disabled = now.checking > 0
  const nameOf = (id) => now.groups.find((g) => g.id === id)?.name ?? id
  same($('corrections'), [now.corrections, now.groups], () => now.corrections.map((c) =>
    el('li', {}, el('div', {}, c.title, el('small', { textContent: correctionWords(c, nameOf) })),
      el('button', { type: 'button', className: 'al-ghost al-small', textContent: 'Forget', ariaLabel: `Forget: ${c.title}`, onclick: () => ask({ do: 'forget', at: c.at }) }))))
  $('desk').hidden = false
  $('off').hidden = true
}

/** Made anew only when it is another: the keys stay where they are. */
function same(box, what, make) {
  const now = JSON.stringify(what)
  if (box.dataset.now === now) return
  box.dataset.now = now
  box.replaceChildren(...make())
}

function mark(source) {
  const id = `mark-${source.plugin}`
  const pick = el('select', { id, onchange: () => ask({ do: 'mark', source: source.plugin, mode: pick.value }) }, el('option', { value: 'off', textContent: 'Off' }), el('option', { value: 'test', textContent: 'Test' }))
  pick.value = source.mode
  return el('div', { className: 'al-set-row' }, el('div', { className: 'al-set-text' }, el('label', { htmlFor: id, textContent: source.name })), el('div', { className: 'al-set-control' }, pick))
}

function drawText() {
  const mine = $('text').value !== kept
  $('save').disabled = !mine
  if (mine) $('saved').textContent = 'Not saved yet'
  else if ($('saved').textContent === 'Not saved yet') $('saved').textContent = ''
}

async function ask(message, timeoutMs = 20_000) {
  try {
    const said = await view.request(message, { timeoutMs })
    $('errors').replaceChildren(...(said.errors ?? []).map((e) => el('li', { textContent: e })))
    if (said.desk) draw(said.desk)
    // After it: a state that is another by this very test wipes only what was said before.
    if (said.test) $('says').textContent = tested = testWords(said.test)
    return said
  } catch {
    if (desk && view.backend !== 'down') return void ($('saved').textContent = 'Secretary did not answer. Try again.')
    $('desk').hidden = true
    $('off').textContent = view.backend === 'down' ? 'Turn Secretary on in a project, above, to write your instructions.' : 'Secretary did not answer. Open this page again.'
    $('off').hidden = false
  }
}

$('text').addEventListener('input', () => {
  typed = true
  drawText()
})
$('save').addEventListener('click', async () => {
  const text = $('text').value
  const said = await ask({ do: 'save', text })
  if (said?.desk) $('saved').textContent = 'Saved. Unread items are sorted again.'
  else if (said?.errors) $('text').focus()
})
$('versions').addEventListener('change', () => {
  const version = desk.versions[Number($('versions').value)]
  if ($('versions').value === '' || !version) return
  $('text').value = version.text
  typed = true
  $('versions').value = ''
  drawText()
})
$('check').addEventListener('click', () => ask({ do: 'check' }))
$('test').addEventListener('click', async () => {
  $('test').disabled = true
  tested = 'Asking the model about a made-up mail…'
  $('says').textContent = tested
  await ask({ do: 'test' }, 60_000)
  $('test').disabled = false
})

await view.ready
view.onMessage((m) => m?.desk && draw(m.desk))
view.onReconnect(() => void ask({ do: 'look' }))
// Nobody is told when the address or the key is saved, in Settings above: looked at again when the person comes from there.
window.addEventListener('focus', () => void ask({ do: 'look' }))
await ask({ do: 'look' })
