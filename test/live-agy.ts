// Opens two small Antigravity CLI sessions in minimized windows and one `agy -p`, sends messages to them, then removes everything.
// It needs `agy` with a saved sign-in and uses a small part of the plan. All files are in a separate home folder that the test makes and deletes.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { run } from '../src/run.ts'
import { asUser, cli, crosstalk, special, task, until, waitForEntry } from './live-tools.ts'

const home = mkdtempSync(join(tmpdir(), 'crosstalk-agy-'))
// The provider finds its folders when it loads, so the variables must be set first. `agy` uses the same variable.
Object.assign(process.env, { USERPROFILE: home, HOME: home })
for (const name of Object.keys(process.env)) if (/^(CLAUDE|CODEX_|ANTIGRAVITY|AI_AGENT)/.test(name)) delete process.env[name]
const { agy, antigravity, findServers } = await import('../src/antigravity.ts')
const { isLocked, lockOwners } = await import('../src/lock.ts')
assert.ok(agy.folder.startsWith(home), 'The test must not use the usual home folder.')

const program = agy.agentapi()
assert.ok(program, 'The Antigravity CLI is not installed.')
const work = join(home, 'work')
const model = ['--model', 'gemini-helium-low']
const windows: number[] = []
let headless: ChildProcess | undefined
/** Set when the cleanup starts. After that, the test must not start a program. */
let ending: Promise<void> | undefined
/** The last start of a window or a server. The cleanup waits for it, because it can only stop what it knows. */
let starting: Promise<unknown> | undefined

function start(...args: Parameters<typeof run>): ReturnType<typeof run> {
  assert.ok(!ending, 'The test was stopped.')
  const result = run(...args)
  starting = result
  return result
}

/** Opens a window as a person does, with its own console. The values come in variables, so they are never code. */
async function openWindow(prompt: string, ...options: string[]): Promise<number> {
  const command = "(Start-Process -PassThru -WindowStyle Minimized -WorkingDirectory $env:WORK -FilePath conhost.exe -ArgumentList $env:ARGUMENTS).Id"
  const args = [program!, ...options, ...model, '--prompt-interactive', prompt].map((value) => `"${value}"`).join(' ')
  const { stdout, stderr } = await start('powershell', ['-NoProfile', '-Command', command], { ...process.env, WORK: work, ARGUMENTS: args, PSModulePath: undefined })
  const pid = Number(stdout.trim())
  assert.ok(pid, stderr)
  windows.push(pid)
  return pid
}

/** This keeps a session busy until the test writes the file. */
const waitFor = (file: string) => `Run this exact command in the shell one time and wait until it ends: node wait.js ${file}`
/** Windows can give the id of an ended process to another program, so the image name must also agree. */
const stop = (pid: number, image: string) => run('taskkill', ['/PID', String(pid), '/T', '/F', '/FI', `IMAGENAME eq ${image}`])
const saved = (): string[] => (existsSync(join(agy.folder, 'brain')) ? readdirSync(join(agy.folder, 'brain')) : [])
/** A session appears late, so an error is not the end. The last one is in the output. */
let problem = ''
const list = () =>
  antigravity.list((text) => (problem = text)).catch((error: Error) => {
    problem = error.message
    return []
  })
const transcript = (id: string) => readFileSync(join(agy.folder, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), 'utf8')
/** A send needs exactly one process on the lock file. A virus scanner can add one for a short time, so another count is not the end. */
const hasOneOwner = (id: string) =>
  until(`exactly one process has ${id} open`, async () => (await lockOwners([join(agy.folder, 'presence', `${id}.lock`)]))[0]!.length === 1)
const idle = (id: string) => until(`${id} is idle`, async () => (await list()).find((session) => session.id === id && session.state === 'idle'))

/** Sends with the command and checks that it reports the delivery. Exit code 4 means that nothing was sent, for example because the computer is busy. */
async function send(to: string, text: string, from: string | undefined, ...options: string[]) {
  const attempt = () => crosstalk(['send', `antigravity:${to}`, text, ...options], { antigravity: from })
  let result = await attempt()
  for (let i = 0; i < 2 && result.code === 4; i++) {
    console.error(`Again: ${result.stderr.trim()}`)
    result = await attempt()
  }
  assert.equal(result.code, 0, result.stderr)
  return result.stdout
}

async function removeAll() {
  await starting
  if (headless?.pid && headless.exitCode === null) await stop(headless.pid, 'agy.exe')
  for (const pid of windows) await stop(pid, 'conhost.exe')
  await run(program!, ['server', 'stop'])
  // The folder is new, so each server in it belongs to this test.
  for (const { pid } of findServers(agy)) await stop(pid, 'agy.exe')
  // agy saves a sign-in token in this folder, so an error here must not stay hidden.
  rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 })
}
const cleanUp = () => (ending ??= removeAll())

// Node does not run `finally` on Ctrl+C. A second Ctrl+C must not stop the cleanup.
process.on('SIGINT', () => {
  cleanUp().then(
    () => process.exit(130),
    (error) => {
      console.error(error)
      process.exit(1)
    },
  )
})

try {
  mkdirSync(join(agy.folder, 'cache'), { recursive: true })
  mkdirSync(work)
  // Without this folder, PowerShell writes its cache into the current folder.
  mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
  writeFileSync(join(agy.folder, 'cache', 'onboarding.json'), JSON.stringify({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: true, onboardingComplete: true }))
  // The agents must find this copy of the command, so that they use the same line as after `npm link`.
  mkdirSync(join(home, 'bin'))
  writeFileSync(join(home, 'bin', 'crosstalk.cmd'), `@node "${cli}" %*\r\n`)
  process.env.PATH = join(home, 'bin') + delimiter + process.env.PATH
  const rule = /"command\(regex:crosstalk.*"/.exec(readFileSync(new URL('../README.md', import.meta.url), 'utf8'))
  assert.ok(rule, 'The README has no allow rule for the CLI.')
  const allow = [JSON.parse(rule[0]), 'command(regex:node wait\\.js \\w+)']
  // In its default mode "auto", agy decides by itself about a command, so a test of the allow rule would always pass.
  const asking = { agentMode: '', toolPermission: 'request-review' }
  writeFileSync(join(agy.folder, 'settings.json'), JSON.stringify({ ...asking, trustedWorkspaces: [work], permissions: { allow } }))
  writeFileSync(join(work, 'mark.js'), "require('fs').writeFileSync(require('path').join(__dirname, '..', 'mark'), '')")
  writeFileSync(join(work, 'wait.js'), "const { existsSync } = require('fs'); setInterval(() => existsSync(process.argv[2]) && process.exit(), 200); setTimeout(() => process.exit(), 240000)")

  // On a busy computer this command gives up and ends its server, so it can need more than one attempt.
  await until('the shared server runs', async () => {
    const { code, stderr } = await start(program, ['server', 'start'])
    if (code !== 0) console.error(`Again: ${stderr.trim()}`)
    return existsSync(join(agy.folder, 'daemon', 'cli-server.json'))
  })
  await openWindow(task, '--server')
  const shared = (await until('the session of the shared server is in the list', async () => (await list())[0])).id
  const ownWindow = await openWindow(task)
  const own = (await until('the session with its own server is in the list', async () => (await list()).find(({ id }) => id !== shared))).id
  const sessions = [shared, own]
  for (const id of sessions) {
    await waitForEntry(antigravity, id, 'assistant', 'READY')
    await idle(id)
    await hasOneOwner(id)
  }
  assert.equal(findServers(agy).length, 2, 'Each session must have another server.')
  console.log('ok  a session with the shared server and one with its own server are in the list')

  assert.ok(!ending, 'The test was stopped.')
  headless = spawn(program, [...model, '-p', waitFor('never')], { cwd: work, stdio: 'ignore', windowsHide: true })
  const printing = await until('agy -p has a conversation open', async () =>
    saved().find((id) => !sessions.includes(id) && isLocked(join(agy.folder, 'presence', `${id}.lock`))),
  )
  assert.deepEqual((await antigravity.list()).map(({ id }) => id).sort(), [...sessions].sort())
  const refused = await crosstalk(['send', `antigravity:${printing}`, 'Reply: NEVERONE'], { antigravity: own })
  assert.equal(refused.code, 3, refused.stdout)
  assert.match(refused.stderr, /no local server/)
  assert.ok(isLocked(join(agy.folder, 'presence', `${printing}.lock`)), 'agy -p ended before the check.')
  console.log('ok  a session of agy -p is not in the list and gets no message')

  for (const [to, from, word] of [[shared, own, 'BRAVOSHARED'], [own, shared, 'BRAVOOWN']] as const) {
    const text = special.replace('BRAVO', word)
    await send(to.slice(0, 8), text, from)
    const entry = await waitForEntry(antigravity, to, 'peer', text)
    assert.ok(entry.text!.startsWith(`[crosstalk] From antigravity:${from}`), entry.text)
    assert.ok(entry.text!.endsWith(`\n\n${text}`), `The text changed on its way:\n${entry.text}`)
    await waitForEntry(antigravity, to, 'assistant', word)
    assert.ok(!transcript(from).includes(word), 'The message is also in the other session.')
  }
  for (const [to, from, word] of [[shared, own, 'ECHOSHARED'], [own, shared, 'ECHOOWN']] as const) {
    await idle(to)
    const text = asUser.replace('ECHO', word)
    await send(to, text, from, '--as', 'user')
    assert.equal((await waitForEntry(antigravity, to, 'user', word)).text, text)
    await waitForEntry(antigravity, to, 'assistant', word)
    assert.ok(!transcript(from).includes(word), 'The message is also in the other session.')
  }
  console.log('ok  an idle session gets a message from an agent and as the user, only in the right transcript')

  for (const [to, from, name] of [[shared, own, 'SHARED'], [own, shared, 'OWN']] as const) {
    for (const [options, kind] of [[[], 'peer'], [['--as', 'user'], 'user']] as const) {
      const word = `BUSY${kind.toUpperCase()}${name}`
      await idle(to)
      await send(to, waitFor(word), undefined, '--as', 'user')
      await until(`${to} runs the command`, async () => transcript(to).includes(`wait.js ${word}`) && (await list()).some(({ id, state }) => id === to && state === 'busy'))
      await hasOneOwner(to)
      const report = await send(to, `Reply: ${word}`, from, ...options)
      assert.match(report, /\(busy\)/, 'The session was not busy, so the check says nothing.')
      writeFileSync(join(work, word), '')
      await waitForEntry(antigravity, to, kind, word)
      await waitForEntry(antigravity, to, 'assistant', word)
      assert.ok(!transcript(from).includes(word), 'The message is also in the other session.')
    }
  }
  console.log('ok  a busy session gets a message from an agent and as the user')

  // The agent itself runs the command, so this also checks the environment that agy gives to its shell.
  for (const [to, from, name] of [[shared, own, 'SHARED'], [own, shared, 'OWN']] as const) {
    await idle(from)
    const command = `crosstalk send antigravity:${to} "Reply: CHARLIE${name}"`
    await send(from, `Run this command in the terminal, one time: ${command}`, undefined, '--as', 'user')
    const asked = await waitForEntry(antigravity, to, 'peer', `CHARLIE${name}`)
    const sender = /^\[crosstalk\] From antigravity:([\w-]+)/.exec(asked.text!)?.[1]
    assert.equal(sender, from)
    await send(sender!, `Reply: DELTA${name}`, to)
    await waitForEntry(antigravity, from, 'peer', `DELTA${name}`)
    await waitForEntry(antigravity, from, 'assistant', `DELTA${name}`)
  }
  console.log('ok  an agent of each session sends a message by itself and gets the reply')

  // Each agent waits for an answer after this, so it must be the last task of both sessions.
  for (const [id, line] of [[own, 'crosstalk list; node mark.js'], [shared, 'node mark.js; crosstalk list']] as const) {
    await idle(id)
    const before = transcript(id).length
    await send(id, `Run this exact line in the terminal, one time and as one command: ${line}`, undefined, '--as', 'user')
    const added = () => transcript(id).slice(before)
    await until('the agent starts the line', async () => added().includes('"name":"run_command"'))
    await sleep(20_000)
    assert.ok(!existsSync(join(home, 'mark')) && !added().includes('Command output:'), `The rule also allowed a second command:\n${added()}`)
    assert.ok((await list()).some((session) => session.id === id && session.state === 'busy'), 'The agent does not wait for an answer.')
  }
  console.log('ok  the allow rule of the README lets an agent run crosstalk, but not a line with a second command')

  await stop(ownWindow, 'conhost.exe')
  await until('the closed session leaves the list', async () => !(await list()).some(({ id }) => id === own))
  for (const options of [[], ['--as', 'user']]) {
    const late = await crosstalk(['send', `antigravity:${own}`, 'Reply: NEVERTWO', ...options], { antigravity: shared })
    assert.equal(late.code, 3, late.stdout)
    assert.match(late.stderr, /No Antigravity CLI process has it open/)
  }
  const read = await crosstalk(['read', `antigravity:${own}`], {})
  assert.match(read.stdout, /READY/)
  console.log('ok  a closed session gets no message, and its transcript can be read')

  for (const id of saved().filter((id) => antigravity.find(id).length)) {
    assert.doesNotMatch(transcript(id), /server restart/i, 'A wrong server got a message.')
    assert.doesNotMatch(transcript(id), /NEVER(ONE|TWO)/)
  }
  console.log('ok  no transcript has a notice of a server restart')
} catch (error) {
  if (problem) console.error(`The last problem of the list: ${problem}`)
  throw error
} finally {
  await cleanUp()
}
