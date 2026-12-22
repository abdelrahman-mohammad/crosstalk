import { spawn } from 'node:child_process'
import { closeSync, type Dirent, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { ifNotRemoved, ifPresent } from './files.ts'
import { isLocked } from './lock.ts'
import { codexBase, readCodex } from './reader.ts'
import { findProgram, run } from './run.ts'
import { CrosstalkError, EXIT, type Delivery, type Entry, type Provider, type Session, type State } from './types.ts'

const codexHome = process.env.CODEX_HOME ?? join(homedir(), '.codex')
const TAIL_BYTES = 1024 * 1024
const TIMEOUT_MS = 15_000

/** A private `codex app-server`, over the documented protocol. */
export interface CodexServer {
  call(method: string, params: object): Promise<any>
  stop(): void
}

/** Starts a server. `answer` gives the answer to a question of the server, for example for an approval. */
export async function startCodex(answer?: (method: string, params: any) => object): Promise<CodexServer> {
  const file = findProgram('codex')
  if (!file) throw new CrosstalkError('Codex did not start: spawn codex ENOENT', EXIT.unavailable)
  const server = spawn(file, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const waiting = new Map<number, { resolve: (result: any) => void; reject: (error: Error) => void }>()
  let ended: Error | undefined
  const end = (reason: string) => {
    ended ??= new Error(reason)
    for (const { reject } of waiting.values()) reject(ended)
    waiting.clear()
  }
  server.on('error', (error) => end(error.message))
  server.on('exit', (code) => end(`"codex app-server" ended (${code}).`))
  server.stdin.on('error', () => {})
  const write = (message: object) => server.stdin.write(`${JSON.stringify(message)}\n`)
  createInterface({ input: server.stdout }).on('line', (line) => {
    const { id, method, params, result, error } = JSON.parse(line)
    if (method) {
      if (id !== undefined && answer) write({ id, result: answer(method, params) })
      return
    }
    const request = waiting.get(id)
    waiting.delete(id)
    if (error) request?.reject(new Error(error.message))
    else request?.resolve(result)
  })

  let lastId = 0
  const call = (method: string, params: object) =>
    new Promise<any>((resolve, reject) => {
      if (ended) return reject(ended)
      const id = ++lastId
      waiting.set(id, { resolve, reject })
      write({ id, method, params })
    })
  const stop = () => void server.kill()
  const timer = setTimeout(stop, TIMEOUT_MS)
  try {
    await call('initialize', { clientInfo: { name: 'crosstalk', title: 'crosstalk', version: '0.1.0' } })
  } catch (error) {
    stop()
    throw new CrosstalkError(`Codex did not start: ${(error as Error).message}`, EXIT.unavailable)
  } finally {
    clearTimeout(timer)
  }
  write({ method: 'initialized' })
  return { call, stop }
}

async function openThreadDetails(ids: string[]): Promise<any[]> {
  const server = await startCodex()
  const timer = setTimeout(server.stop, TIMEOUT_MS)
  try {
    const { data } = await server.call('thread/list', {
      includedThreadIds: ids.slice(0, 100),
      limit: 100,
      modelProviders: [],
      sourceKinds: ['cli', 'vscode', 'exec', 'appServer', 'unknown'],
    })
    return data
  } catch (error) {
    throw new CrosstalkError(`Codex did not answer thread/list: ${(error as Error).message}`, EXIT.unavailable)
  } finally {
    clearTimeout(timer)
    server.stop()
  }
}

function openThreads(): string[] {
  const folder = join(codexHome, 'thread-writer-locks')
  return (ifPresent(() => readdirSync(folder)) ?? [])
    .filter((file) => /^[0-9a-f].*\.lock$/.test(file) && isLocked(join(folder, file)))
    .map((file) => file.slice(0, -'.lock'.length))
}

/** One transcript file. A thread gets one more file, with its own id, after an undo. */
interface Rollout {
  thread: string
  file: string
  path: string
}

/** True for a folder and for a link to one. A link that only leads to itself is no folder. */
function isFolder(item: Dirent, path: string): boolean {
  if (!item.isSymbolicLink()) return item.isDirectory()
  try {
    return ifNotRemoved(() => statSync(path))?.isDirectory() ?? false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') return false
    throw error
  }
}

/** One spelling for each folder, also through links. Without a real path it is the path itself, and the read of the folder shows the error. */
function realPath(folder: string): string {
  // Only the native function gives one spelling for a path on Windows. Some drives do not support it, and there the other one still finds a link back.
  for (const find of [realpathSync.native, realpathSync]) {
    try {
      return find(folder)
    } catch {}
  }
  return folder
}

/**
 * All files below the folder, also through links. `done` holds the real path of each folder that was read, so a link back does not start a loop.
 * The recursive mode of `readdirSync` stops when one folder disappears.
 */
function filesBelow(folder: string, done: Set<string>): Dirent[] {
  const real = realPath(folder)
  if (done.has(real)) return []
  const items = ifNotRemoved(() => readdirSync(folder, { withFileTypes: true }))
  if (!items) return []
  // Only now, because a link that disappears before the read must not hide its target.
  done.add(real)
  return items.flatMap((item) => {
    const path = join(folder, item.name)
    return isFolder(item, path) ? filesBelow(path, done) : [item]
  })
}

/** All transcript files, oldest first. */
export function rollouts(): Rollout[] {
  const done = new Set<string>()
  return ['sessions', 'archived_sessions']
    .flatMap((name) => filesBelow(join(codexHome, name), done))
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((item) => {
      const match = /^rollout-[\dT-]{19}-([0-9a-f-]{36})(?:_([0-9a-f-]{36}))?\.jsonl(\.zst)?$/.exec(item.name)
      return match ? [{ thread: match[1]!, file: match[2] ?? match[1]!, path: join(item.parentPath, item.name) }] : []
    })
}

/** Reads the newest file of the thread, after the part of the older files that it continues. */
async function* readThread(id: string): AsyncGenerator<Entry> {
  const all = rollouts()
  const parts: { path: string; before: number }[] = []
  let rollout = all.findLast(({ thread }) => thread === id)
  let before = Infinity
  while (rollout) {
    parts.unshift({ path: rollout.path, before })
    const base = await codexBase(rollout.path)
    before = base?.before ?? 0
    rollout = base && all.find(({ file }) => file === base.file)
  }
  for (const part of parts) yield* readCodex(part.path, part.before)
}

/** An open thread is idle when its last turn has ended. */
export function stateOf(path: string): State {
  const file = openSync(path, 'r')
  try {
    const { size } = fstatSync(file)
    const tail = Buffer.alloc(Math.min(size, TAIL_BYTES))
    readSync(file, tail, 0, tail.length, size - tail.length)
    const events = [...tail.toString().matchAll(/"type":"event_msg","payload":\{"type":"(task_started|task_complete|turn_aborted)"/g)]
    const last = events.at(-1)?.[1]
    // A long turn can start before the tail. A short file without a turn is a new thread.
    if (!last) return size > TAIL_BYTES ? 'busy' : 'idle'
    return last === 'task_started' ? 'busy' : 'idle'
  } finally {
    closeSync(file)
  }
}

/** Codex shows each message of the queue as a user message, with or without the header. */
async function queue(id: string, text: string): Promise<Delivery> {
  const { code, stdout, stderr } = await run(findProgram('codex'), ['queue', `--thread=${id}`, `--message=${text}`])
  return code === 0 ? { delivered: true } : { delivered: false, reason: `"codex queue" failed (${code}). ${(stderr || stdout).trim()}` }
}

/** Codex (App, CLI and IDE), through its own command-line program and its transcript files. */
export const codex: Provider = {
  name: 'codex',

  // In a subagent this is the main thread, which is the one that can get an answer.
  self: (env) => env.CODEX_SESSION_ID || env.CODEX_THREAD_ID || undefined,

  async list() {
    if (!existsSync(codexHome)) throw new CrosstalkError('Codex is not installed.', EXIT.unavailable)
    const ids = openThreads()
    if (!ids.length) return []
    return (await openThreadDetails(ids)).map((item: any): Session => ({
      provider: 'codex',
      id: item.id,
      title: item.name ?? (item.preview?.trim().split('\n')[0].slice(0, 80) || undefined),
      state: (item.path ? ifPresent(() => stateOf(item.path)) : undefined) ?? 'unknown',
      folder: item.cwd,
      updated: new Date(item.updatedAt * 1000).toISOString(),
    }))
  },

  find: (idStart) => [...new Set(rollouts().map(({ thread }) => thread))].filter((id) => id.startsWith(idStart)),

  read: readThread,

  send: queue,
  sendAsUser: queue,
}
