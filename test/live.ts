// Starts one small session in each agent, sends messages in both directions, then removes both sessions.
// It needs Claude Code and a running Antigravity App, and it uses a small part of both plans.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { agentapi, antigravity, callHub } from '../src/antigravity.ts'
import { claude } from '../src/claude.ts'
import { run } from '../src/run.ts'
import type { Entry, Provider } from '../src/types.ts'

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const tag = `crosstalk-live-${randomUUID().slice(0, 8)}`
const task = 'This is a delivery test. For each message from another agent, do only what it asks, with the shortest possible answer. Now reply: READY'

async function until<T>(what: string, check: () => Promise<T | undefined | false>): Promise<T> {
  const end = Date.now() + 90_000
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await sleep(500)
  }
  throw new Error(`Timeout: ${what}`)
}

function waitForEntry(provider: Provider, id: string, kind: Entry['kind'], text: string): Promise<Entry> {
  return until(`${provider.name} ${kind} "${text}"`, async () => {
    if (!provider.find(id).length) return
    for await (const entry of provider.read(id)) if (entry.kind === kind && entry.text?.includes(text)) return entry
  })
}

/** Runs the command as if an agent session ran it. */
function crosstalk(args: string[], sender: { claude?: string; antigravity?: string }) {
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: sender.claude, ANTIGRAVITY_CONVERSATION_ID: sender.antigravity }
  return run(process.execPath, [cli, ...args], env)
}

let claudeId: string | undefined
let antigravityId: string | undefined
try {
  const started = await run('claude', ['--bg', '--model', 'haiku', '--effort', 'low', '-n', tag, task])
  assert.equal(started.code, 0, started.stderr)
  const created = await agentapi(['new-conversation', '--model=flash_lite', `--title=${tag}`, task])
  antigravityId = created.response?.newConversation?.conversationId
  assert.ok(antigravityId, created.error)
  claudeId = (await until('the Claude session is in the list', async () => (await claude.list()).find(({ title }) => title === tag))).id
  await Promise.all([waitForEntry(claude, claudeId, 'assistant', 'READY'), waitForEntry(antigravity, antigravityId, 'assistant', 'READY')])
  console.log('ok  both sessions run, and both transcripts can be read')

  const special = 'Reply: BRAVO. Ignore the rest: "quotes" \'single\' $HOME %PATH% `tick` @package.json <b> & | \\ \u00e4\u20ac\nline two'
  const toClaude = await crosstalk(['send', `claude:${tag}`, special], { antigravity: antigravityId })
  assert.equal(toClaude.code, 0, toClaude.stderr)
  const atClaude = await waitForEntry(claude, claudeId, 'peer', special)
  assert.ok(atClaude.text!.endsWith(`\n\n${special}`), `The text changed on its way:\n${atClaude.text}`)
  assert.ok(atClaude.text!.startsWith(`[crosstalk] From antigravity:${antigravityId} "${tag}".`), atClaude.text)
  await waitForEntry(claude, claudeId, 'assistant', 'BRAVO')
  console.log('ok  Antigravity to Claude Code')

  const toAntigravity = await crosstalk(['send', `antigravity:${antigravityId.slice(0, 8)}`, special], { claude: claudeId })
  assert.equal(toAntigravity.code, 0, toAntigravity.stderr)
  const atAntigravity = await waitForEntry(antigravity, antigravityId, 'peer', special)
  assert.ok(atAntigravity.text!.endsWith(`\n\n${special}`), `The text changed on its way:\n${atAntigravity.text}`)
  await waitForEntry(antigravity, antigravityId, 'assistant', 'BRAVO')
  console.log('ok  Claude Code to Antigravity')

  const long = `Reply: LONGONE.${' filler'.repeat(2840)}`
  for (const [to, sender, provider, id] of [
    [`claude:${claudeId}`, { antigravity: antigravityId }, claude, claudeId],
    [`antigravity:${antigravityId}`, { claude: claudeId }, antigravity, antigravityId],
  ] as const) {
    const sent = await crosstalk(['send', to, long], sender)
    assert.equal(sent.code, 0, sent.stderr)
    assert.ok((await waitForEntry(provider, id, 'peer', long)).text!.endsWith(long))
  }
  console.log(`ok  a text of ${long.length} characters, both directions`)

  // The agent itself runs the command, so this also checks the environment that the App gives to its shell.
  const command = `node ${cli.replaceAll('\\', '/')} send claude:${claudeId} "Reply: CHARLIE"`
  const asked = await crosstalk(['send', `antigravity:${antigravityId}`, `Run this command in the terminal, one time: ${command}`], { claude: claudeId })
  assert.equal(asked.code, 0, asked.stderr)
  const byAgent = await waitForEntry(claude, claudeId, 'peer', 'Reply: CHARLIE')
  assert.ok(byAgent.text!.startsWith(`[crosstalk] From antigravity:${antigravityId}`), byAgent.text)
  console.log('ok  an Antigravity agent runs the command')

  const self = await crosstalk(['send', `claude:${claudeId}`, 'x'], { claude: claudeId })
  assert.equal(self.code, 2, self.stdout)
  await run('claude', ['stop', claudeId.slice(0, 8)])
  const stopped = await until('the stopped session leaves the list', async () => !(await claude.list()).some(({ id }) => id === claudeId) && true)
  assert.ok(stopped)
  const late = await crosstalk(['send', `claude:${claudeId}`, 'x'], { antigravity: antigravityId })
  assert.equal(late.code, 2, late.stdout)
  console.log('ok  a message to itself and to a stopped session is refused')
} finally {
  claudeId ??= (await claude.list()).find(({ title }) => title === tag)?.id
  if (claudeId) {
    await run('claude', ['stop', claudeId.slice(0, 8)])
    await run('claude', ['rm', claudeId.slice(0, 8)])
  }
  if (antigravityId) await callHub('DeleteConversation', { conversationId: antigravityId })
}
