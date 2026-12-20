import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

// The provider finds its folder when it loads, so the variable must be set first.
const home = mkdtempSync(join(tmpdir(), 'crosstalk-codex-'))
process.env.CODEX_HOME = home
const { codex, stateOf } = await import('../src/codex.ts')
const { isLocked } = await import('../src/lock.ts')
after(() => rmSync(home, { recursive: true }))

const thread = '01a00000-0000-7000-8000-000000000001'
const second = '01a00000-0000-7000-8000-000000000002'
const folder = join(home, 'sessions', '2026', '01', '01')
mkdirSync(folder, { recursive: true })

function write(name: string, records: object[]): string {
  const path = join(folder, name)
  writeFileSync(path, records.map((record) => JSON.stringify(record)).join('\n'))
  return path
}
const at = (second: number) => `2026-01-01T00:00:0${second}.000Z`
const event = (ordinal: number, time: number, payload: object) => ({ timestamp: at(time), ordinal, type: 'event_msg', payload })
const says = (ordinal: number, time: number, text: string) =>
  event(ordinal, time, { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'Text', text }] } })

test('reads a thread after an undo as one conversation', async () => {
  write(`rollout-2026-01-01T00-00-00-${thread}.jsonl`, [
    { timestamp: at(0), ordinal: 0, type: 'session_meta', payload: {} },
    says(1, 1, 'kept'),
    says(2, 2, 'undone'),
  ])
  write(`rollout-2026-01-01T00-00-03-${thread}_${second}.jsonl`, [
    { timestamp: at(3), ordinal: 1, type: 'session_meta', payload: { history_base: { thread_id: thread, end_ordinal_exclusive: 2 } } },
    says(2, 4, 'new'),
  ])
  assert.deepEqual(codex.find('01a000'), [thread])
  const entries = await Array.fromAsync(codex.read(thread))
  assert.deepEqual(entries.map(({ text }) => text), ['kept', 'new'])
  assert.ok(entries[1]!.cursor > Date.parse(at(2)), 'a reader that saw the undone part also gets the new part')
})

test('a thread is busy from the start of a turn to its end', () => {
  const start = event(1, 1, { type: 'task_started' })
  const end = event(2, 2, { type: 'task_complete' })
  assert.equal(stateOf(write('new.jsonl', [])), 'idle')
  assert.equal(stateOf(write('busy.jsonl', [start, end, start])), 'busy')
  assert.equal(stateOf(write('idle.jsonl', [start, end])), 'idle')
})

test('a lock file that no process holds is not an open thread', async () => {
  const locks = join(home, 'thread-writer-locks')
  mkdirSync(locks)
  writeFileSync(join(locks, `${thread}.lock`), '')
  assert.equal(isLocked(join(locks, `${thread}.lock`)), false)
  assert.deepEqual(await codex.list(), [])
})

test('the sender is the main thread, also in a subagent', () => {
  assert.equal(codex.self({ CODEX_SESSION_ID: 'main', CODEX_THREAD_ID: 'subagent' }), 'main')
  assert.equal(codex.self({}), undefined)
})
