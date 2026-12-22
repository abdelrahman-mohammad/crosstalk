// What the live tests share.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { findProgram, run } from '../src/run.ts'
import type { Entry, Provider } from '../src/types.ts'

export const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
export const tag = `crosstalk-live-${randomUUID().slice(0, 8)}`
export const task = 'This is a delivery test. For each message from another agent, do only what it asks, with the shortest possible answer. Always answer here in this conversation, not with a command. Now reply: READY'
export const special = 'Reply: BRAVO. Ignore the rest: "quotes" \'single\' $HOME %PATH% `tick` @package.json <b> & | \\ \u00e4\u20ac\nline two'

/** The text of a send with `--as user`. It must arrive with no change. */
export const asUser = special.replace('BRAVO', 'ECHO')

/** Runs the Claude Code program. */
export const runClaude = (...args: string[]) => run(findProgram('claude'), args)

/** Starts the small Claude Code session of the test. */
export async function startClaude(...options: string[]): Promise<void> {
  const started = await runClaude('--bg', ...options, '--model', 'haiku', '--effort', 'low', '-n', tag, task)
  assert.equal(started.code, 0, started.stderr)
}

export async function until<T>(what: string, check: () => Promise<T | undefined | false>): Promise<T> {
  const end = Date.now() + 180_000
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await sleep(500)
  }
  throw new Error(`Timeout: ${what}`)
}

export function waitForEntry(provider: Provider, id: string, kind: Entry['kind'], text: string): Promise<Entry> {
  return until(`${provider.name} ${kind} "${text}"`, async () => {
    if (!provider.find(id).length) return
    for await (const entry of provider.read(id)) if (entry.kind === kind && entry.text?.includes(text)) return entry
  })
}

/** Runs the command as if an agent session ran it. */
export function crosstalk(args: string[], sender: { claude?: string; antigravity?: string; codex?: string }) {
  const env = {
    ...process.env,
    CLAUDE_CODE_SESSION_ID: sender.claude,
    ANTIGRAVITY_CONVERSATION_ID: sender.antigravity,
    CODEX_SESSION_ID: sender.codex,
    CODEX_THREAD_ID: undefined,
  }
  // Longer than the limit of each program that the command starts, so the command itself reports a slow one.
  return run(process.execPath, [cli, ...args], env, 180_000)
}
