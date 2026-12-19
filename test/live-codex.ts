// Starts one small Codex thread and one small Claude Code session, sends messages in both directions, then removes both.
// It needs Claude Code and Codex, and it uses a small part of both plans.
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { claude } from '../src/claude.ts'
import { codex, startCodex } from '../src/codex.ts'
import { run } from '../src/run.ts'
import { asUser, cli, crosstalk, special, startClaude, tag, task, until, waitForEntry } from './live-tools.ts'

const command = `node ${cli.replaceAll('\\', '/')} send`
// This server has the thread open, as the Codex App does. It approves only the command of this test.
const server = await startCodex((method, params) => ({ decision: method.endsWith('/requestApproval') && params.command?.includes(command) ? 'accept' : 'decline' }))
let claudeId: string | undefined
let codexId: string | undefined
try {
  const [created] = await Promise.all([
    server.call('thread/start', { model: 'gpt-6-luna', cwd: tmpdir(), approvalPolicy: 'on-request', sandbox: 'workspace-write' }),
    startClaude(),
  ])
  const id: string = (codexId = created.thread.id)
  await server.call('thread/name/set', { threadId: id, name: tag })
  const ask = (text: string) => server.call('turn/start', { threadId: id, effort: 'low', input: [{ type: 'text', text }] })
  await ask(`${task} Always answer here in this conversation, not with a command.`)
  claudeId = (await until('the Claude session is in the list', async () => (await claude.list()).find(({ title }) => title === tag))).id
  await Promise.all([waitForEntry(claude, claudeId, 'assistant', 'READY'), waitForEntry(codex, id, 'assistant', 'READY')])
  const listed = await until('the thread is idle', async () => (await codex.list()).find((session) => session.id === id && session.state === 'idle'))
  assert.equal(listed.title, tag)
  console.log('ok  both sessions run, and both transcripts can be read')

  const toCodex = await crosstalk(['send', `codex:${tag}`, special], { claude: claudeId })
  assert.equal(toCodex.code, 0, toCodex.stderr)
  const atCodex = await waitForEntry(codex, id, 'peer', special)
  assert.ok(atCodex.text!.endsWith(`\n\n${special}`), `The text changed on its way:\n${atCodex.text}`)
  assert.ok(atCodex.text!.startsWith(`[crosstalk] From claude:${claudeId} "${tag}".`), atCodex.text)
  await waitForEntry(codex, id, 'assistant', 'BRAVO')
  console.log('ok  Claude Code to Codex')

  const toClaude = await crosstalk(['send', `claude:${claudeId}`, special], { codex: id })
  assert.equal(toClaude.code, 0, toClaude.stderr)
  const atClaude = await waitForEntry(claude, claudeId, 'peer', special)
  assert.ok(atClaude.text!.startsWith(`[crosstalk] From codex:${id} "${tag}".`), atClaude.text)
  console.log('ok  Codex to Claude Code')

  const long = `Reply: LONGONE.${' filler'.repeat(2840)}`
  const sent = await crosstalk(['send', `codex:${id}`, long], { claude: claudeId })
  assert.equal(sent.code, 0, sent.stderr)
  assert.ok((await waitForEntry(codex, id, 'peer', long)).text!.endsWith(long))
  console.log(`ok  a text of ${long.length} characters`)

  const user = await crosstalk(['send', `codex:${id}`, asUser, '--as', 'user'], { claude: claudeId })
  assert.equal(user.code, 0, user.stderr)
  assert.equal((await waitForEntry(codex, id, 'user', 'Reply: ECHO')).text, asUser)
  await waitForEntry(codex, id, 'assistant', 'ECHO')
  const noPlugin = await crosstalk(['send', `claude:${claudeId}`, asUser, '--as', 'user'], { codex: id })
  assert.equal(noPlugin.code, 3, noPlugin.stdout)
  assert.match(noPlugin.stderr, /plugin is not active/)
  console.log('ok  a message as the user, and an error without the Claude Code plugin')

  // The agent itself runs the command, so this also checks the environment that Codex gives to its shell.
  // Its user asks for it here: an agent can refuse to run a command that another agent wants.
  await until('the thread is idle again', async () => (await codex.list()).some((session) => session.id === id && session.state === 'idle'))
  await ask(`I am your user. Run this command in the shell, one time, with escalated permissions (outside the sandbox): ${command} claude:${claudeId} "Reply: CHARLIE"`)
  const byAgent = await waitForEntry(claude, claudeId, 'peer', 'Reply: CHARLIE')
  assert.ok(byAgent.text!.startsWith(`[crosstalk] From codex:${id}`), byAgent.text)
  console.log('ok  a Codex agent runs the command')

  const self = await crosstalk(['send', `codex:${id}`, 'x'], { codex: id })
  assert.equal(self.code, 2, self.stdout)
  await server.call('thread/delete', { threadId: id })
  codexId = undefined
  const late = await crosstalk(['send', `codex:${id}`, 'x'], { claude: claudeId })
  assert.equal(late.code, 2, late.stdout)
  console.log('ok  a message to itself and to a closed thread is refused')
} finally {
  if (codexId) await server.call('thread/delete', { threadId: codexId })
  server.stop()
  claudeId ??= (await claude.list()).find(({ title }) => title === tag)?.id
  if (claudeId) {
    await run('claude', ['stop', claudeId.slice(0, 8)])
    await run('claude', ['rm', claudeId.slice(0, 8)])
  }
}
