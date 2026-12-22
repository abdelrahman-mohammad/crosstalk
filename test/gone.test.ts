import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { createServer } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, afterEach, mock, test, type TestContext } from 'node:test'

// Other programs remove folders and files while crosstalk searches. These tests do it between two steps of a search.
// Each provider finds its folder when it loads, so the variables must be set first.
const home = fs.mkdtempSync(join(tmpdir(), 'crosstalk-gone-'))
const projects = join(home, 'claude', 'projects')
const sessions = join(home, 'codex', 'sessions')
const appData = join(home, '.gemini', 'antigravity')
Object.assign(process.env, { CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'), USERPROFILE: home, HOME: home })
const { claude } = await import('../src/claude.ts')
const { codex, rollouts } = await import('../src/codex.ts')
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

/** Makes the folder fail as on Windows while another program removes it: some reads give EPERM, then it is not there. */
function removing(path: string) {
  const original = fs.readdirSync as (...args: any[]) => any
  let reads = 0
  mock.method(fs, 'readdirSync', (...args: any[]) => {
    if (args[0] !== path) return original(...args)
    if (++reads < 3) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    fs.rmSync(path, { recursive: true, force: true })
    return original(...args)
  })
  syncBuiltinESMExports()
}

/** Gives these sessions as the answer of `claude agents --json`. */
function runningClaude(...ids: string[]) {
  process.env.PATH = dirname(write(home, 'bin', 'claude.exe'))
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

test('a Claude project folder that is being removed does not stop the search', () => {
  write(projects, 'a-gone', 'session-1.jsonl')
  write(projects, 'b-kept', 'session-2.jsonl')
  removing(join(projects, 'a-gone'))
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

test('a Codex folder that is being removed does not stop the search', () => {
  write(sessions, '2026', '01', rollout(1))
  write(sessions, '2026', '02', rollout(2))
  removing(join(sessions, '2026', '01'))
  assert.deepEqual(codex.find('01a0'), [thread(2)])
})

test('the Codex search reads a folder that has no real path', () => {
  write(sessions, '2026', '02', rollout(2))
  const original = fs.realpathSync.native as (...args: any[]) => any
  mock.method(fs.realpathSync, 'native', (...args: any[]) => {
    if (args[0] === join(sessions, '2026')) throw Object.assign(new Error('EBADF'), { code: 'EBADF' })
    return original(...args)
  })
  assert.ok(codex.find('01a0').includes(thread(2)))
})

/** Makes links in the sessions folder for one test. Only the links are removed after it, not their targets. Junctions need no admin rights. */
function link(t: TestContext, links: Record<string, string>) {
  for (const [name, target] of Object.entries(links)) {
    fs.symlinkSync(target, join(sessions, name), 'junction')
    t.after(() => fs.rmSync(join(sessions, name), { force: true }))
  }
}

test('the Codex search reads a linked folder and shows a missing permission', (t) => {
  write(sessions, '2026', '02', rollout(2))
  write(home, 'other', rollout(3))
  link(t, { link: join(home, 'other') })
  assert.deepEqual(codex.find('01a0'), [thread(2), thread(3)])
  fail('EPERM', 'readdirSync', join(sessions, '2026'))
  assert.throws(() => codex.find('01a0'), { code: 'EPERM' })
})

test('a link that disappears before it is read does not hide its target', (t) => {
  write(home, 'other', rollout(3))
  link(t, { a: join(home, 'other'), b: join(home, 'other') })
  const original = fs.realpathSync.native as (...args: any[]) => any
  mock.method(fs.realpathSync, 'native', (...args: any[]) => {
    const real = original(...args)
    if (args[0] === join(sessions, 'a')) fs.unlinkSync(join(sessions, 'a'))
    return real
  })
  assert.ok(codex.find('01a0').includes(thread(3)))
})

const other = join(home, 'other')
const linkCases: Record<string, Record<string, string>> = {
  'a link to nothing': { a: join(home, 'nothing') },
  'a link to itself': { a: join(sessions, 'a') },
  'two links to each other': { a: join(sessions, 'b'), b: join(sessions, 'a') },
  'a link to its parent folder': { a: sessions },
  'two links to their parent folder': { a: sessions, b: sessions },
  'a link to the Codex folder': { a: join(home, 'codex') },
  'a second link to the same folder': { a: other },
  // Windows does not see a difference between upper and lower case in a path.
  'a link with another spelling of its target': { a: process.platform === 'win32' ? other.toUpperCase() : other },
}
for (const [name, links] of Object.entries(linkCases)) {
  test(`the Codex search finds each transcript one time with ${name}`, (t) => {
    write(sessions, '2026', '02', rollout(2))
    write(other, rollout(3))
    write(home, 'codex', 'archived_sessions', rollout(4))
    link(t, { ...links, normal: other })
    assert.deepEqual(rollouts().map((item) => item.thread), [thread(2), thread(3), thread(4)])
  })
}

test('the Codex search ends with links to their parent folder on a drive without native real paths', (t) => {
  write(sessions, '2026', '02', rollout(2))
  link(t, { a: sessions, b: sessions })
  mock.method(fs.realpathSync, 'native', () => {
    throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' })
  })
  assert.equal(rollouts().filter((item) => item.thread === thread(2)).length, 1)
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
