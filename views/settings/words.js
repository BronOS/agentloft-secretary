// Every sentence of the page that depends on something, without the page.

export const seconds = (ms) => (ms < 950 ? 'under a second' : `${(ms / 1000).toFixed(ms < 9_950 ? 1 : 0)} seconds`)

/** What stands beside Test. */
export function modelWords({ state, model, takes, waiting }) {
  const items = waiting === 1 ? '1 item is' : `${waiting} items are`
  if (state.state === 'setup') return { name: 'Not sorting yet', says: state.text }
  if (state.state === 'error') return { name: 'The model does not work just now', says: `${state.text} ${waiting ? `${items} waiting. ` : ''}Secretary tries again every minute.` }
  const says = [takes === null ? '' : `Answers in about ${seconds(takes)}.`, waiting ? `${items} still to be sorted.` : ''].filter(Boolean).join(' ')
  return { name: model || 'No model yet', says: says || 'It has not been asked yet.' }
}

export const testWords = (test) => (test.group ? `It works: a made-up mail went to ${test.group}, in ${seconds(test.ms)}.` : test.text)

export function rightWords({ corrections, checking }) {
  if (!corrections.length) return 'Each “Wrong?” you save in Inbox. They are looked at again whenever you save your instructions.'
  if (checking) return `Checking, ${checking} to go…`
  const known = corrections.filter((c) => c.right !== null)
  if (!known.length) return `${corrections.length} saved. Not checked yet.`
  return `${known.filter((c) => c.right).length} of ${known.length} would be sorted as you said.`
}

/** `nameOf`: a group's name by its id. */
export function correctionWords(c, nameOf) {
  const belongs = `${nameOf(c.group)}${c.not ? `, not ${nameOf(c.not)}` : ''}${c.keep ? ', and not marked read' : ''}`
  return [c.name, belongs, c.note && `“${c.note}”`, c.right === false && 'The model still says something else'].filter(Boolean).join('. ')
}
