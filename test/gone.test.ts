import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { createServer } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, mock, test } from 'node:test'

// Other programs remove folders and files while crosstalk searches. These tests do it between two steps of a search.
// Each provider finds its folder when it loads, so the variables must be set first.
const home = fs.mkdtempSync(join(tmpdir(), 'crosstalk-gone-'))
const projects = join(home, 'claude', 'projects')
const sessions = join(home, 'codex', 'sessions')
const appData = join(home, '.gemini', 'antigravity')
Object.assign(process.env, { CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'), USERPROFILE: home, HOME: home })
const { claude } = await import('../src/claude.ts')
const { codex } = await import('../src/codex.ts')
const { antigravity } = await import('../src/antigravity.ts')

after(() => fs.rmSync(home, { recursive: true }))
afterEach(() => {
  mock.restoreAll()
  syncBuiltinESMExports()
})

function write(...path: string[]): string {
  const file = join(...path)
  fs.mkdirSync(join(file, '..'), { recursive: true })
  fs.writeFileSync(file, '')
  return file
}

/** Runs `action` after the first call of the function for this path, as another program can do. */
function afterFirst(name: 'readdirSync' | 'existsSync', path: string, action: () => void) {
  const original = fs[name] as (...args: any[]) => any
  let isDone = false
  mock.method(fs, name, (...args: any[]) => {
    const result = original(...args)
    if (args[0] === path && !isDone) {
      isDone = true
      action()
    }
    return result
  })
  syncBuiltinESMExports()
}

const remove = (path: string) => () => fs.rmSync(path, { recursive: true })

/** Makes the function fail for this path. */
function fail(code: string, name: 'readdirSync' | 'statSync', path: string) {
  const original = fs[name] as (...args: any[]) => any
  mock.method(fs, name, (...args: any[]) => {
    if (args[0] === path) throw Object.assign(new Error(code), { code })
    return original(...args)
  })
  syncBuiltinESMExports()
}

/** Gives these sessions as the answer of `claude agents --json`. */
function runningClaude(...ids: string[]) {
  const rows = ids.map((sessionId) => ({ sessionId, pid: 1, name: sessionId }))
  mock.method(childProcess, 'execFile', (...args: any[]) => {
    args.at(-1)(null, JSON.stringify(rows), '')
    return {}
  })
  syncBuiltinESMExports()
}

test('a Claude project folder that disappears does not stop the search', () => {
  write(projects, 'a-gone', 'session-1.jsonl')
  write(projects, 'b-kept', 'session-2.jsonl')
  afterFirst('readdirSync', projects, remove(join(projects, 'a-gone')))
  assert.deepEqual(claude.find('session'), ['session-2'])
})

test('a Claude transcript that disappears leaves its session in the list, without a time', async () => {
  const gone = write(projects, 'b-kept', 'session-3.jsonl')
  write(projects, 'b-kept', 'session-2.jsonl')
  runningClaude('session-3', 'session-2')
  afterFirst('existsSync', gone, remove(gone))
  const list = await claude.list()
  assert.deepEqual(list.map(({ id, updated }) => [id, typeof updated]), [['session-3', 'undefined'], ['session-2', 'string']])
})

test('a Claude folder or transcript without permission is still an error', async () => {
  const file = write(projects, 'b-kept', 'session-2.jsonl')
  fail('EPERM', 'readdirSync', join(projects, 'b-kept'))
  assert.throws(() => claude.find('session'), { code: 'EPERM' })
  runningClaude('session-2')
  fail('EPERM', 'statSync', file)
  await assert.rejects(claude.list(), { code: 'EPERM' })
})

const thread = (end: number) => `01a00000-0000-7000-8000-00000000000${end}`
const rollout = (end: number) => `rollout-2026-01-01T00-00-00-${thread(end)}.jsonl`

test('a Codex folder that disappears does not stop the search', () => {
  write(sessions, '2026', '01', rollout(1))
  write(sessions, '2026', '02', rollout(2))
  afterFirst('readdirSync', join(sessions, '2026'), remove(join(sessions, '2026', '01')))
  assert.deepEqual(codex.find('01a0'), [thread(2)])
})

test('the Codex search reads a linked folder and shows a missing permission', () => {
  write(sessions, '2026', '02', rollout(2))
  write(home, 'other', rollout(3))
  fs.symlinkSync(join(home, 'other'), join(sessions, 'link'), 'junction')
  assert.deepEqual(codex.find('01a0'), [thread(2), thread(3)])
  fail('EPERM', 'readdirSync', join(sessions, '2026'))
  assert.throws(() => codex.find('01a0'), { code: 'EPERM' })
})

test('an Antigravity hub file that disappears does not stop the search for the App', async () => {
  const server = createServer((_, response) => response.end('{"conversations":[{"id":"one"}]}'))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  after(() => server.close())
  const daemon = join(appData, 'daemon')
  const gone = write(daemon, 'hub_1.json')
  fs.writeFileSync(join(daemon, 'hub_2.json'), JSON.stringify({ pid: process.pid, httpPort: (server.address() as AddressInfo).port, csrfToken: 'x' }))
  afterFirst('readdirSync', daemon, remove(gone))
  assert.deepEqual((await antigravity.list()).map(({ id }) => id), ['one'])
})

test('an Antigravity folder that disappears after the first look counts as empty', () => {
  const brain = join(appData, 'brain')
  fs.mkdirSync(brain)
  fail('ENOENT', 'readdirSync', brain)
  assert.deepEqual(antigravity.find('one'), [])
})
