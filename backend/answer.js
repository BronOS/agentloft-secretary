// The model's answer: the shape it is asked in, and the check of what comes. The decision comes first in it, so that an answer that was cut short
// still has it.

import { isObject, line } from './items.js'

const NO_DUE = /^(none|n\/a|na|null|no|nil|nothing|no deadline|not specified|unknown|[-–—.]*)[.!]*$/i

/** @param {string[]} groups the ids */
export const schemaOf = (groups) => ({
  type: 'object',
  additionalProperties: false,
  required: ['group', 'score', 'mark_read', 'summary', 'reason', 'due_text'],
  properties: {
    group: { type: 'string', enum: groups },
    score: { type: 'integer' },
    mark_read: { type: 'boolean' },
    summary: { type: 'string' },
    reason: { type: 'string' },
    due_text: { type: 'string' },
  },
})

/** Some start small and some end with a full stop: beside each other they should not. */
const sentence = (text) => text.slice(0, 1).toUpperCase() + text.slice(1).replace(/(?<!\.)\.$/, '')

/** @returns {{ group: string, score: number, mark: boolean, line: string, why: string, due: string } | null} */
export function answerFrom(text, groups) {
  if (typeof text !== 'string') return null
  // What a model says before its answer: its thoughts, or a fence.
  const bare = text.replace(/^[\s\S]*<\/think>/, '')
  let v
  try {
    v = JSON.parse(bare.slice(bare.indexOf('{'), bare.lastIndexOf('}') + 1))
  } catch {
    return null
  }
  if (!isObject(v) || typeof v.group !== 'string') return null
  const group = v.group.trim().toLowerCase()
  if (!groups.includes(group) || typeof v.score !== 'number' || !Number.isFinite(v.score)) return null
  const due = line(v.due_text, 80)
  return {
    group,
    score: Math.round(Math.min(100, Math.max(0, v.score))),
    mark: v.mark_read === true,
    line: line(v.summary, 200),
    why: sentence(line(v.reason, 160)),
    due: NO_DUE.test(due) ? '' : due,
  }
}
