import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, beforeEach, mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { EXIT } from '../src/types.ts'

// The provider finds its folders when it loads, so the variables must be set first.
const home = fs.mkdtempSync(join(tmpdir(), 'crosstalk-antigravity-'))
Object.assign(process.env, { USERPROFILE: home, HOME: home, LOCALAPPDATA: join(home, 'local') })
const { agy, antigravity, app: appInfo, callServer } = await import('../src/antigravity.ts')
const { findRunning } = await import('../src/address.ts')

const app = join(home, '.gemini', 'antigravity')
const cli = join(home, '.gemini', 'antigravity-cli')
const [red, blue, headless] = [1, 2, 3].map((end) => `0000000${end}-0000-4000-8000-000000000000`) as [string, string, string]
// Two processes that are alive during the test. The tests only look at their ids.
const [first, second] = [process.pid, process.ppid]
const DEAD = 2 ** 30
const TOKEN = 'invented-token'

/** The lock files that a process holds, with the process ids that the Restart Manager gives. */
let locks: Record<string, number[]> = {}
let lookupFails = false
let isBlocked = false
let lookups = 0
/** The calls of agentapi, with the port that each one used. */
let sent: { program: string; args: string[]; port: number }[] = []
let agentapiAnswer = { stdout: '{"response":{"sendMessage":{}}}', stderr: '' }

const write = (text: string, ...path: string[]) => {
  const file = join(...path)
  fs.mkdirSync(join(file, '..'), { recursive: true })
  fs.writeFileSync(file, text)
}

const program = join(home, 'local', 'agy', 'bin', 'agy.exe')
const appProgram = join(home, 'local', 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe')

beforeEach(() => {
  ;[locks, lookupFails, isBlocked, lookups, sent] = [{}, false, false, 0, []]
  agentapiAnswer = { stdout: '{"response":{"sendMessage":{}}}', stderr: '' }
  for (const path of [program, appProgram]) write('', path)
  const readFileSync = fs.readFileSync as (...args: any[]) => any
  mock.method(fs, 'readFileSync', (...args: any[]) => {
    if (locks[/([\w-]+)\.lock$/.exec(String(args[0]))?.[1] ?? '']) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    return readFileSync(...args)
  })
  mock.method(childProcess, 'execFile', (file: string, args: string[], options: any, done: any) => {
    assert.ok(![...args, file].some((value) => value.includes(TOKEN)), 'a token is in a command line')
    if (/powershell/i.test(file)) {
      if (isBlocked) throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' })
      lookups++
      const paths: string[] = options.env.CROSSTALK_FILES.split('|')
      const owners = paths.map((path) => `owners:${locks[/([\w-]+)\.lock$/.exec(path)![1]!]!.join(',')}`)
      setImmediate(() => (lookupFails ? done({ code: 1 }, '', 'This is blocked.') : done(null, owners.join('\r\n'), '')))
    } else {
      assert.equal(options.env.ANTIGRAVITY_CSRF_TOKEN, TOKEN)
      sent.push({ program: file, args, port: Number(options.env.ANTIGRAVITY_LS_ADDRESS.split(':')[1]) })
      setImmediate(() => done(null, agentapiAnswer.stdout, agentapiAnswer.stderr))
    }
    return {}
  })
  syncBuiltinESMExports()
})
afterEach(() => {
  mock.restoreAll()
  syncBuiltinESMExports()
  fs.rmSync(join(home, '.gemini'), { recursive: true, force: true })
})
after(() => fs.rmSync(home, { recursive: true }))

type Conversations = Record<string, 'RUNNING' | 'IDLE'>

/** A local server of the App or of the CLI, with its file. It records the conversations that get a message as the user. */
async function serve(folder: string, pid: number, conversations: Conversations | 'fails', title = (id: string) => `Title ${id[7]}`) {
  const asUser: string[] = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    if (conversations === 'fails') return response.writeHead(500).end()
    if (request.url!.endsWith('/SendUserCascadeMessage')) asUser.push(JSON.parse(body).cascadeId)
    const rows = Object.entries(conversations).map(([id, state]) => ({ id, annotations: { title: title(id) }, state: { runState: `RUN_STATE_${state}` } }))
    response.end(JSON.stringify({ conversations: rows }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  after(() => server.close())
  const { port } = server.address() as AddressInfo
  serverFile(folder, pid, port)
  return { port, asUser, stop: () => new Promise((resolve) => server.close(resolve)) }
}

const serverFile = (folder: string, pid: number, port: number) =>
  write(JSON.stringify({ pid, httpPort: port, csrfToken: TOKEN }), folder, 'daemon', `${folder === app ? 'hub' : 'cli'}_${port}.json`)

/** A saved conversation of the CLI. With owners, these processes have it open. */
function conversation(id: string, owners?: number[]) {
  write('', cli, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')
  write('', cli, 'presence', `${id}.lock`)
  if (owners) locks[id] = owners
}

const listed = async () => (await antigravity.list()).map(({ id, state }) => [id, state])
const running = (id: string) => findRunning(`antigravity:${id}`, [antigravity])

test('without a CLI server, the App works alone and nothing looks for the owner', async () => {
  const { port } = await serve(app, first, { [red]: 'IDLE' })
  serverFile(cli, DEAD, 1)
  conversation(headless, [second])
  assert.deepEqual(await listed(), [[red, 'idle']])
  assert.deepEqual(await antigravity.send(red, 'hello', ''), { delivered: true })
  assert.deepEqual(sent, [{ program: appProgram, args: ['agentapi', 'send-message', red, 'hello'], port }])
  assert.equal(lookups, 0)
})

test('a CLI file whose process id now belongs to another program is not a server', async () => {
  await serve(app, first, {})
  const closed = await serve(cli, second, {})
  await closed.stop()
  conversation(red, [second])
  const problems: string[] = []
  assert.deepEqual(await antigravity.list((problem) => problems.push(problem)), [])
  assert.deepEqual([problems, lookups], [[], 0])
})

test('the list shows only conversations that a process with a server has open', async () => {
  await serve(cli, first, { [red]: 'IDLE', [blue]: 'IDLE', [headless]: 'RUNNING' })
  conversation(red, [first])
  conversation(blue)
  conversation(headless, [DEAD])
  assert.deepEqual(await listed(), [[red, 'idle']])
  assert.equal(lookups, 1)
})

test('with two servers, each message goes only to the one whose process has the conversation open', async () => {
  const one = await serve(cli, first, { [red]: 'IDLE', [blue]: 'RUNNING' })
  const two = await serve(cli, second, { [red]: 'IDLE', [blue]: 'IDLE' })
  conversation(red, [first])
  conversation(blue, [second])
  assert.deepEqual(await listed(), [[red, 'idle'], [blue, 'busy']])
  await antigravity.send(blue, 'hello', '')
  await antigravity.send(red, 'hello', '')
  assert.deepEqual(sent.map(({ program, args, port }) => [program, args[2], port]), [[program, blue, two.port], [program, red, one.port]])
  await antigravity.sendAsUser(blue, 'hello')
  assert.deepEqual([one.asUser, two.asUser], [[], [blue]])
})

test('a conversation that two processes have open gets no message, also when only one of them has a server', async () => {
  await serve(cli, first, { [red]: 'IDLE' })
  for (const other of [second, DEAD]) {
    if (other === second) await serve(cli, second, { [red]: 'IDLE' })
    conversation(red, [first, other])
    assert.deepEqual(await listed(), [])
    await assert.rejects(running(red), { exitCode: EXIT.notDelivered, message: /More than one process/ })
    assert.equal((await antigravity.send(red, 'hello', '')).delivered, false)
  }
  assert.equal(sent.length, 0)
})

test('a conversation that two processes have open is a problem of the list, so a title that also names another session is not clear', async () => {
  await serve(cli, first, { [red]: 'IDLE', [blue]: 'IDLE' }, () => 'Same title')
  conversation(red, [first, DEAD])
  conversation(blue, [first])
  const problems: string[] = []
  assert.deepEqual((await antigravity.list((problem) => problems.push(problem))).map(({ id }) => id), [blue])
  assert.match(problems.join(), new RegExp(`${red}.*More than one process`))
  await assert.rejects(running('Same title'), { exitCode: EXIT.unavailable, message: /is not clear.*More than one process/ })
  assert.equal((await running(blue)).id, blue)
})

test('one command looks for the owners one time', async () => {
  await serve(cli, first, { [red]: 'IDLE' })
  conversation(red, [first])
  await Promise.all([antigravity.list(), antigravity.list()])
  await antigravity.send(red, 'hello', '')
  assert.deepEqual([lookups, sent.length], [1, 1])
})

test('a conversation that nobody has open, or only a process without a server, gives exit code 3 and the reason', async () => {
  conversation(red)
  conversation(headless, [DEAD])
  const closed = { exitCode: EXIT.notDelivered, message: /No Antigravity CLI process has it open/ }
  const noServer = { exitCode: EXIT.notDelivered, message: /no local server.*agy -p/ }
  await assert.rejects(running(red), closed)
  await assert.rejects(running(headless), noServer)
  await serve(cli, first, { [red]: 'IDLE', [headless]: 'IDLE' })
  await assert.rejects(running(red.slice(0, 8)), closed)
  await assert.rejects(running(headless), noServer)
  await assert.rejects(running('missing'), { exitCode: EXIT.usage })
})

test('a conversation that closes after the search gets no message', async () => {
  const { asUser } = await serve(cli, first, { [red]: 'IDLE' })
  for (const send of [antigravity.send, antigravity.sendAsUser]) {
    conversation(red, [first])
    await antigravity.list()
    locks = {}
    const { delivered, reason } = await send(red, 'hello', '')
    assert.equal(delivered, false)
    assert.match(reason!, /No Antigravity CLI process has it open/)
  }
  assert.deepEqual([sent, asUser], [[], []])
})

test('a failed search for the owner leaves the App in the list and never guesses a receiver', async () => {
  lookupFails = true
  await serve(cli, first, { [red]: 'IDLE' })
  conversation(red, [first])
  const unknown = { exitCode: EXIT.unavailable, message: /which process.*This is blocked/s }
  await assert.rejects(antigravity.list(), unknown)
  await assert.rejects(running(red), unknown)

  await serve(app, second, { [blue]: 'IDLE' })
  const problems: string[] = []
  assert.deepEqual((await antigravity.list((problem) => problems.push(problem))).map(({ id }) => id), [blue])
  assert.match(problems.join(), /This is blocked/)
  await assert.rejects(running(red), unknown)
  assert.equal((await running(blue)).id, blue)
  // A CLI conversation that the search did not see can have the same title.
  await assert.rejects(running('Title 2'), unknown)
})

test('a virus scanner that blocks PowerShell gives an error that the user can act on', async () => {
  isBlocked = true
  await serve(cli, first, { [red]: 'IDLE' })
  conversation(red, [first])
  await assert.rejects(running(red), { exitCode: EXIT.unavailable, message: /which process.*EPERM/ })
})

test('a server that does not answer is a problem, not an empty list', async () => {
  await serve(app, first, 'fails')
  await assert.rejects(antigravity.list(), { exitCode: EXIT.unavailable, message: /App did not answer/ })
  await serve(cli, second, { [red]: 'IDLE' })
  conversation(red, [second])
  const problems: string[] = []
  assert.equal((await antigravity.list((problem) => problems.push(problem)))[0]!.id, red)
  assert.match(problems.join(), /App did not answer/)
})

test('the token is in no error', async () => {
  await serve(cli, first, { [red]: 'IDLE' })
  conversation(red, [first])
  write(`{"csrfToken":"${TOKEN}`, cli, 'daemon', 'cli_2.json')
  agentapiAnswer = { stdout: '', stderr: `bad token ${TOKEN}` }
  await antigravity.list()
  const { delivered, reason } = await antigravity.send(red, 'hello', '')
  assert.equal(delivered, false)
  assert.match(reason!, /bad token/)
  assert.doesNotMatch(reason!, new RegExp(TOKEN))
})

test('an error says when neither the App nor the CLI runs', async () => {
  await assert.rejects(antigravity.list(), { exitCode: EXIT.unavailable, message: /App.*CLI.*not running/ })
})

test('transcripts of the App and of the CLI are found', async () => {
  conversation(red)
  write('{"source":"MODEL","type":"PLANNER_RESPONSE","content":"from the App"}', app, 'brain', blue, '.system_generated', 'logs', 'transcript.jsonl')
  assert.deepEqual(antigravity.find('0000000').sort(), [red, blue])
  assert.equal((await Array.fromAsync(antigravity.read(blue)))[0]?.text, 'from the App')
  assert.deepEqual(await Array.fromAsync(antigravity.read(red)), [])
})

test('agentapi is never a program in the current folder', async () => {
  const { LOCALAPPDATA, PATH } = process.env
  try {
    delete process.env.LOCALAPPDATA
    process.env.PATH = ['', '.', 'tools', home].join(';')
    // The query gives a new copy of the module, which reads the variables again.
    const fresh: typeof import('../src/antigravity.ts') = await import(`${'../src/antigravity.ts'}?without-local-app-data`)
    assert.equal(fresh.app.agentapi(), undefined)
    assert.equal(fresh.agy.agentapi(), undefined)
    for (const program of [fresh.app, fresh.agy]) {
      const missing = { exitCode: EXIT.unavailable, message: `The agentapi program of the ${program.name} is not in its default folder.` }
      await assert.rejects(fresh.agentapi({ program, pid: 1, port: 1, token: TOKEN }, []), missing)
    }
    write('', home, 'agy.exe')
    assert.equal(fresh.agy.agentapi(), join(home, 'agy.exe'))
  } finally {
    Object.assign(process.env, { LOCALAPPDATA, PATH })
  }
  assert.deepEqual([appInfo.agentapi(), agy.agentapi()], [appProgram, program], 'the default folder comes before PATH')
})

/** Starts a server that only this test uses, and gives its port. */
async function listen(answer: RequestListener): Promise<number> {
  const server = createServer(answer)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  after(() => {
    server.closeAllConnections()
    server.close()
  })
  return (server.address() as AddressInfo).port
}

/** Runs the real command in its own process, because the exit code of a promise that never settles shows only there. */
async function command(args: string[], env: NodeJS.ProcessEnv) {
  const cliFile = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
  const child = childProcess.spawn(process.execPath, [cliFile, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let [stdout, stderr] = ['', '']
  child.stdout.on('data', (part) => (stdout += part))
  child.stderr.on('data', (part) => (stderr += part))
  const [code] = await once(child, 'close')
  return { code, stdout, stderr }
}

test('a call to the local server does not go to a proxy', async () => {
  await serve(app, first, { [red]: 'IDLE' })
  let proxied = 0
  const proxy = `http://127.0.0.1:${await listen((_, response) => {
    proxied++
    response.writeHead(502).end()
  })}`
  const { NO_PROXY, no_proxy, ...rest } = process.env
  // Node reads these variables only when it starts.
  const env = { ...rest, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxy, http_proxy: proxy }
  const { stdout } = await command(['list', '--provider', 'antigravity'], env)
  assert.equal(proxied, 0)
  assert.match(stdout, new RegExp(red))
})

test('a server that closes the connection without an answer gives an error and exit code 4', async () => {
  for (const method of ['ListConversations', 'SendUserCascadeMessage']) {
    const port = await listen((request, response) => {
      if (request.url!.endsWith(method)) response.writeHead(101, { connection: 'Upgrade', upgrade: 'other' }).end()
      else response.end(JSON.stringify({ conversations: [{ id: red }] }))
    })
    fs.rmSync(join(app, 'daemon'), { recursive: true, force: true })
    serverFile(app, first, port)
    const { code, stdout, stderr } = await command(['send', `antigravity:${red}`, 'hello', '--as', 'user'], process.env)
    assert.equal(code, EXIT.unavailable, `${method}: ${stdout}${stderr}`)
    assert.match(stderr, new RegExp(`did not answer ${method}: The connection closed without an answer`))
  }
})

const call = (port: number, token = TOKEN) => callServer({ program: appInfo, pid: first, port, token }, 'ListConversations', {})
const failure = (message: RegExp) => ({ exitCode: EXIT.unavailable, message })

test('a redirect of the local server is not followed', async () => {
  let followed = 0
  const target = await listen((_, response) => {
    followed++
    response.end('{}')
  })
  const port = await listen((_, response) => response.writeHead(307, { Location: `http://127.0.0.1:${target}/` }).end())
  await assert.rejects(call(port), failure(/did not answer ListConversations: HTTP 307$/))
  assert.equal(followed, 0)
})

test('a token that cannot be in a header is in no error', async () => {
  const port = await listen((_, response) => response.end('{}'))
  await assert.rejects(call(port, `${TOKEN}\nx`), (error: Error) => {
    assert.match(error.message, /did not answer ListConversations/)
    assert.doesNotMatch(error.message, new RegExp(TOKEN))
    return true
  })
})

test('an answer is read as UTF-8, also when a character is in two parts', async () => {
  const bytes = Buffer.from('{"title":"L\u00f6sche \u{1f600}"}')
  const port = await listen(async (_, response) => {
    for (const byte of bytes) {
      response.write(Buffer.of(byte))
      await new Promise((resolve) => setImmediate(resolve))
    }
    response.end()
  })
  assert.deepEqual(await call(port), { title: 'L\u00f6sche \u{1f600}' })
})

test('a broken, a cut and a late answer are errors, and a closed port is a server that is gone', async () => {
  await assert.rejects(call(await listen((_, response) => response.end('{"a'))), failure(/did not answer ListConversations: .*JSON/))
  const cut = await listen((_, response) => {
    response.writeHead(200, { 'Content-Length': 100 }).write('{')
    setImmediate(() => response.destroy())
  })
  await assert.rejects(call(cut), failure(/did not answer ListConversations/))

  const limits: number[] = []
  const timeout = AbortSignal.timeout
  mock.method(AbortSignal, 'timeout', (limit: number) => {
    limits.push(limit)
    return timeout.call(AbortSignal, 300)
  })
  const late = failure(/did not answer ListConversations: The operation was aborted due to timeout$/)
  await assert.rejects(call(await listen(() => {})), late)
  await assert.rejects(call(await listen((_, response) => void response.write('{'))), late)
  assert.deepEqual(limits, [15_000, 15_000])

  const { port, stop } = await serve(app, first, {})
  await stop()
  assert.equal(await call(port), undefined)
})
