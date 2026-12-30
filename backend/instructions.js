// The person's instructions: plain text. The model reads all of it as it is written; code reads only the list under `# Groups`.
//
// - A section begins with a line `# Title`. `# Groups` has one line for each group, `- Name: what belongs there`; a line that is
//   indented goes on with the one above it.
// - A group's id is its name in lower case with `-` for spaces. The model answers with the id, Inbox shows the name.

export const MOST = 16_000
const MOST_GROUPS = 20
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const LINE = /^[-*] +([^:]+?) *: *(.*)$/

export const DEFAULT_TEXT = `# Groups
- Now: someone waits for my answer today, something is broken, or it blocks others
- Today: asks something of me this week, or something assigned to me has news
- FYI: good to know, nothing asked of me
- Rest: newsletters, advertising, small talk, and everything else

# What may be marked read
- newsletters and advertising
- automatic mail about something that went well
- chat that needs nothing from me

# Rules
- A question that a person asks me directly is never Rest. One to a whole group asks nothing of me, unless it names me.
- Something that names me may not be marked read.
`

const idOf = (name) => name.trim().toLowerCase().replace(/\s+/g, '-')

/** @returns {{ groups: { id: string, name: string }[], text: string, errors: string[] }} `text` is what the model reads, with the ids in the list. */
export function read(source) {
  const lines = String(source).replace(/\r\n?/g, '\n').split('\n')
  const [groups, errors, out] = [[], [], []]
  let [inside, seen] = [false, 0]
  if (source.length > MOST) errors.push(`It is longer than ${MOST.toLocaleString('en')} characters.`)
  lines.forEach((line, i) => {
    if (/^# *\S/.test(line)) {
      inside = /^# *groups *$/i.test(line)
      seen += inside ? 1 : 0
      if (inside && seen === 2) errors.push('“# Groups” is there twice.')
      return out.push(line)
    }
    if (!inside || !line.trim() || /^\s/.test(line)) return out.push(line)
    const [, name, what] = LINE.exec(line) ?? []
    const id = name && idOf(name)
    if (!id || !ID.test(id)) {
      errors.push(name ? `Line ${i + 1}: a group’s name has letters a to z, digits, spaces and “-”, at most 32.` : `Line ${i + 1} is not “- Group: what belongs there”.`)
    } else if (groups.some((g) => g.id === id)) errors.push(`Line ${i + 1}: the group “${name}” is there twice.`)
    else groups.push({ id, name })
    out.push(id ? `- ${id}: ${what}` : line)
  })
  if (!groups.length && !errors.length) errors.push('Name at least one group, under “# Groups”.')
  if (groups.length > MOST_GROUPS) errors.push(`More than ${MOST_GROUPS} groups.`)
  return { groups, text: out.join('\n').trim(), errors }
}
