# Secretary for agentloft

A plugin for [agentloft](https://github.com/BronOS/agentloft): it sorts your Inbox by instructions you write in your own words, with a
language model on a server of your own. Each unread item gets a group, one line that says what it is, and the reason why it is there.

It reads the items your sources give to Inbox, asks the model about them one by one, and tells Inbox. It opens nothing, answers nobody and
changes nothing: where your instructions let it mark something read, it only says that it would.

What it reads goes to the address you saved and to no other. agentloft asks you before it lets Secretary use that address. No full text of
a mail or a message is kept; what is kept is what the list shows, your corrections and what the model said.

It needs agentloft 0.8.0 or newer, Inbox, and at least one source, such as Gmail.

## Setting it up

1. Have a model server that speaks as OpenAI's does (`/v1/chat/completions`): llama.cpp, Ollama, LM Studio, vLLM and others do. It may be on
   this computer or on another one in your network.
2. In Settings › Plugins › Secretary, type its address, for example `http://studio.local:8080/v1`, and allow it. If it asks for a key, set
   the API key.
3. Leave the model's name empty to use the first one the server has.
4. Press Test. A made-up mail is sorted, and you see how long it took.
5. Change the instructions there to what you want. The groups are the lines under `# Groups`; the first one is what needs you now.

A small model is enough. With Qwen's 35B mixture of experts, thinking off, an item takes about two seconds.

## When it is wrong

Press “Wrong?” at the item in Inbox and say where it belongs, and a word about why if you like. It moves at once. The next items from the same
sender, or in the same place, are judged with that in mind. Whenever you save your instructions, your corrections are looked at again, and
Settings says how many would now be sorted as you said.

## Tests

They need a checkout of agentloft with its tools (`pnpm install`, `scripts/fetch-deno`). It is looked for at `../agentloft`; `AGENTLOFT`
names another folder.

```sh
node scripts/test.mjs                 # node, deno, lint and types
node scripts/test.mjs e2e             # in Chromium and WebKit, against a test daemon of that checkout
```

For the last one build the daemon there first: `pnpm -C client build`, then
`cargo build -p agentloft-daemon -p aloft -p stand-in-agent`. No test asks a real model. `testkit/try-model.mjs` does, by hand, with made-up
items, to see how well one sorts.

## Licence

MIT, see [LICENSE](LICENSE).
