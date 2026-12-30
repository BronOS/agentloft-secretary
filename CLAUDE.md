# Secretary, a plugin for agentloft

`bronos.secretary` gives each unread item of the Inbox's sources a verdict: a group, a line, a reason. The person's instructions decide, a
model on the person's own server reads. Inbox shows it all; Secretary has only its card in Settings. It is installed like anyone's plugin and
has only what the public API gives.

In the agentloft checkout (`../agentloft`): `docs/plugins/guide.md` is the plugin API, `docs/plugins/inbox-feed.md` what a source gives,
`docs/plugins/inbox-sorting.md` what Secretary gives, `docs/design/022-inbox/design.md` the design of the family.

## Layout

- `backend/main.ts` puts the parts together, answers Inbox and the settings page.
- `sources.js`, `items.js`, `latch.js`: follow the sources' lists. The same files as in Inbox: change them there too.
- `sorter.js` decides what is judged next, and holds the rules around the model; `keep.js` is all that is stored; `told.js` numbers the verdicts
  and tells what changed.
- `instructions.js` reads the groups out of the person's text and has the text a new one starts with. `prompt.js` is every word the model gets,
  `answer.js` checks what it says, `model.js` speaks to the server.
- `views/settings/`: the card. `words.js` has its sentences.
- `testkit/`: a made-up source, a stand-in for the model server, and `try-model.mjs` for a real one.
- `scripts/card.svg` is the card's drawing: `../agentloft/scripts/render-plugin-cards scripts/card.svg card.png`.

## Commands

- `node scripts/test.mjs` runs `node`, `deno`, `lint` and `types`; name one to run it alone.
- `node scripts/test.mjs e2e [--project=chromium]`: the specs, against the daemon built in the checkout. From an agentloft tab:
  `env -u AGENTLOFT_TOKEN`. On a Mac no `--trace on` with WebKit.
- After a change of `prompt.js` or of the text a new one starts with: `SERVER=… KEY_FILE=… node testkit/try-model.mjs 2`, and raise `PROMPT`
  in `prompt.js`, or no item is judged again.

## Rules

- An item is hostile text. It stands between tags with a random name, `clean` takes out what looks like them, and the model's answer can only
  name one of the groups and whether the instructions allow a mark (`no text of an item gets out of its tags`, `an answer is checked`).
- Code decides what a mark needs: never in the first group, only where a source can, only what is unread. Nothing is marked read at a source
  (`it asks a source for texts alone`, `test/sorter.test.mjs`).
- The person's correction stands over any answer of the model for that `rev`.
- No full text is kept (`a full text is never kept`), and no item, instruction, answer or key is in a log or an error.
- The model is asked one thing at a time: the server is somebody's own computer.
- No test asks a real model. No private data in this repository. No link out of this folder may be in it.
