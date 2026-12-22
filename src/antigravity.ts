import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { Agent, request, type IncomingMessage } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ifPresent } from './files.ts'
import { isLocked, lockOwners } from './lock.ts'
import { readAntigravity } from './reader.ts'
import { findProgram, pathFolders, run } from './run.ts'
import { CrosstalkError, EXIT, type Delivery, type Provider, type Session, type State } from './types.ts'

const gemini = join(homedir(), '.gemini')
const localAppData = process.env.LOCALAPPDATA ?? ''

/** The App and the CLI have the same local server, transcripts and agentapi. They differ only in this. */
interface Program {
  name: string
  folder: string
  serverFile: RegExp
  /** The full path of the program that contains agentapi, or undefined when it is not there. */
  agentapi(): string | undefined
}

export const app: Program = {
  name: 'Antigravity App',
  folder: join(gemini, 'antigravity'),
  serverFile: /^hub_\d+\.json$/,
  agentapi: () => findProgram('language_server', [join(localAppData, 'Programs', 'antigravity', 'resources', 'bin')]),
}

export const agy: Program = {
  name: 'Antigravity CLI',
  folder: join(gemini, 'antigravity-cli'),
  serverFile: /^cli_\d+\.json$/,
  agentapi: () => findProgram('agy', [join(localAppData, 'agy', 'bin'), ...pathFolders()]),
}

/** A local server of a running program. The token must not get into a command line, an error or an output. */
export interface Server {
  program: Program
  pid: number
  port: number
  token: string
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The servers of a program, newest first. Old files stay after a restart, so the process must be alive. */
export function findServers(program: Program): Server[] {
  const folder = join(program.folder, 'daemon')
  return (ifPresent(() => readdirSync(folder)) ?? [])
    .filter((file) => program.serverFile.test(file))
    .flatMap((file) => {
      const path = join(folder, file)
      return ifPresent(() => ({ time: statSync(path).mtimeMs, text: readFileSync(path, 'utf8') })) ?? []
    })
    .sort((a, b) => b.time - a.time)
    .flatMap(({ text }): Server[] => {
      try {
        const { pid, httpPort, csrfToken } = JSON.parse(text)
        return [{ program, pid, port: httpPort, token: csrfToken }]
      } catch {
        return [] // The program still writes this file. The error of JSON.parse would show the token.
      }
    })
    .filter(({ pid, port, token }) => Number.isInteger(pid) && Number.isInteger(port) && typeof token === 'string' && isAlive(pid))
}

/** Sends JSON to a local port and gives the JSON answer. Its own agent never uses a proxy, as `fetch` can do, so the token stays on this computer. */
async function post(port: number, path: string, headers: Record<string, string>, body: object): Promise<any> {
  const signal = AbortSignal.timeout(15_000)
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path, method: 'POST', headers, agent: new Agent(), signal }, resolve)
        .on('error', reject)
        // Node closes a connection that switches to another protocol (HTTP 101) with no response and no error. Without this, the promise never settles.
        .on('close', () => reject(new Error('The connection closed without an answer.')))
        .end(JSON.stringify(body))
    })
    const { statusCode = 0 } = response
    if (statusCode < 200 || statusCode > 299) {
      response.destroy()
      throw new Error(`HTTP ${statusCode}`)
    }
    return JSON.parse(Buffer.concat(await Array.fromAsync(response)).toString())
  } catch (error) {
    throw signal.aborted ? signal.reason : error
  }
}

/**
 * Calls a method of the local server. These methods are not documented, so an update can break them.
 * The result is undefined when nothing listens on the port: the file is old, and its process id belongs to another program now.
 */
export async function callServer(
  { program, port, token }: Server,
  method: 'ListConversations' | 'DeleteConversation' | 'SendUserCascadeMessage',
  body: object,
): Promise<any> {
  const service = method === 'SendUserCascadeMessage' ? 'exa.language_server_pb.LanguageServerService' : 'product.v1.ConversationService'
  try {
    const headers = { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': token }
    return await post(port, `/${service}/${method}`, headers, body)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') return
    throw new CrosstalkError(`The ${program.name} did not answer ${method}: ${(error as Error).message}`, EXIT.unavailable)
  }
}

/** Runs the agentapi program for this server. A failure is in `error`; it does not throw for a refused command. */
export async function agentapi({ program, port, token }: Server, args: string[]): Promise<{ response?: any; error?: string }> {
  const file = program.agentapi()
  if (!file) throw new CrosstalkError(`The agentapi program of the ${program.name} is not in its default folder.`, EXIT.unavailable)
  const env = { ...process.env, ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${port}`, ANTIGRAVITY_CSRF_TOKEN: token }
  const result = await run(file, ['agentapi', ...args], env)
  const [stdout, stderr] = [result.stdout, result.stderr].map((text) => text.replaceAll(token, '<token>')) as [string, string]
  try {
    return JSON.parse(stdout)
  } catch {
    return { error: `agentapi failed (${result.code}). ${stderr.trim()}` }
  }
}

/** A session and the only server that can give it a message. */
interface Route {
  session: Session
  server: Server
}

const states: Record<string, State> = { RUN_STATE_RUNNING: 'busy', RUN_STATE_IDLE: 'idle' }

/** All saved conversations that a server knows, or undefined when the server is gone. */
async function conversations(server: Server): Promise<Route[] | undefined> {
  const body = await callServer(server, 'ListConversations', {})
  return body && (body.conversations ?? []).map((item: any): Route => {
    const uri = item.metadata?.workspaces?.[0]?.workspaceFolderAbsoluteUri
    const session: Session = {
      provider: 'antigravity',
      id: item.id,
      title: item.annotations?.title ?? item.state?.summary,
      state: states[item.state?.runState] ?? 'unknown',
      folder: uri?.startsWith('file:') ? fileURLToPath(uri) : undefined,
      updated: item.state?.updateTime,
    }
    return { session, server }
  })
}

const lockPath = (id: string) => join(agy.folder, 'presence', `${id}.lock`)

function openInCli(): string[] {
  return (ifPresent(() => readdirSync(join(agy.folder, 'presence'))) ?? [])
    .filter((file) => /^[\w-]+\.lock$/.test(file))
    .map((file) => file.slice(0, -'.lock'.length))
    .filter((id) => isLocked(lockPath(id)))
}

/** What a search found. `problems` are the parts that failed. */
interface Search {
  routes: Route[]
  /** The ids that more than one process has open. */
  contested: string[]
  problems: string[]
}

const NOT_RUNNING = 'The Antigravity App and the Antigravity CLI are not running.'

/** The App has one server for all its conversations. */
async function searchApp(): Promise<Search | undefined> {
  const [server] = findServers(app)
  const routes = server && (await conversations(server))
  return routes && { routes, contested: [], problems: [] }
}

/**
 * Each CLI window can have its own server, and each server lists and accepts all saved conversations.
 * But a server that does not have the conversation open loads a second copy and writes into the same transcript.
 * So a conversation belongs only to the server whose process holds its lock.
 * The lookup names each process that has the lock file open, not only the holder, so with two processes the owner is not known.
 */
async function searchCli(): Promise<Search | undefined> {
  const answers = await Promise.allSettled(
    findServers(agy).map(async (server) => ({ server, known: await conversations(server) })),
  )
  const failed = answers.filter(({ status }) => status === 'rejected') as PromiseRejectedResult[]
  const servers = answers.flatMap((answer) => (answer.status === 'fulfilled' && answer.value.known ? [answer.value] : []))
  if (!servers.length) {
    if (failed.length) throw failed[0]!.reason
    return
  }
  const ids = openInCli()
  const owners = ids.length ? await lockOwners(ids.map(lockPath)) : []
  const contested = ids.filter((_, index) => owners[index]!.length > 1)
  const routes = ids.flatMap((id, index): Route[] => {
    const own = servers.filter(({ server }) => owners[index]!.includes(server.pid))
    if (own.length !== 1 || contested.includes(id)) return []
    // The state of another process can be old, so one server that says "busy" is sufficient.
    const known = [...own, ...servers].flatMap((item) => item.known!.filter(({ session }) => session.id === id))
    const session: Session = { ...(known[0]?.session ?? { provider: 'antigravity', id, state: 'unknown' }) }
    if (known.some((route) => route.session.state === 'busy')) session.state = 'busy'
    return [{ session, server: own[0]!.server }]
  })
  return { routes, contested, problems: failed.map(({ reason }) => reason.message) }
}

/** The result is undefined when no server runs. */
async function search(): Promise<Search | undefined> {
  const parts = await Promise.allSettled([searchApp(), searchCli()])
  const found = parts.flatMap((part) => (part.status === 'fulfilled' && part.value ? [part.value] : []))
  const failed = parts.filter(({ status }) => status === 'rejected') as PromiseRejectedResult[]
  if (!found.length) {
    if (failed.length) throw failed[0]!.reason
    return
  }
  return {
    routes: found.flatMap(({ routes }) => routes),
    contested: found.flatMap(({ contested }) => contested),
    problems: [...found.flatMap(({ problems }) => problems), ...failed.map(({ reason }) => reason.message)],
  }
}

/** `send` asks for the list two times at once, for the receiver and for the sender, and both get one search. */
let current: Promise<Search | undefined> | undefined
/** The routes of the last search. A send uses them only one time, because a conversation can move to another process. */
let last: Route[] | undefined
/** False when the last search failed in some part, so that a missing session says nothing. */
let isComplete = true
let contested: string[] = []

function searchOnce(): Promise<Search | undefined> {
  return (current ??= search()
    .then(
      (result) => {
        last = result?.routes
        contested = result?.contested ?? []
        isComplete = !result?.problems.length
        return result
      },
      (error) => {
        last = undefined
        contested = []
        isComplete = false
        throw error
      },
    )
    .finally(() => (current = undefined)))
}

const CLOSED = 'No Antigravity CLI process has it open.'

const isClosed = ({ session, server }: Route) => server.program === agy && !isLocked(lockPath(session.id))

/** Gives the message to the server of the conversation, if this server still has it. */
async function deliver(id: string, give: (server: Server) => Promise<Delivery>): Promise<Delivery> {
  const routes = last ?? (await searchOnce())?.routes ?? []
  last = undefined
  const route = routes.find(({ session }) => session.id === id)
  if (!route) return { delivered: false, reason: unreachable(id) ?? 'The conversation is not open.' }
  if (isClosed(route)) return { delivered: false, reason: CLOSED }
  return give(route.server)
}

const CONTESTED =
  'More than one process has it open, so its owner is not known. A virus scanner or another crosstalk command can cause this for a short time. Try again.'

function unreachable(idStart: string): string | undefined {
  const ids = (ifPresent(() => readdirSync(join(agy.folder, 'brain'))) ?? []).filter((id) => id.startsWith(idStart))
  if (ids.length !== 1) return
  if (!isLocked(lockPath(ids[0]!))) return CLOSED
  if (contested.includes(ids[0]!)) return CONTESTED
  if (isComplete) return 'The process that has it open has no local server, as with "agy -p".'
}

function transcriptPath(id: string): string | undefined {
  return [app, agy]
    .map(({ folder }) => join(folder, 'brain', id, '.system_generated', 'logs'))
    .flatMap((logs) => [join(logs, 'transcript_full.jsonl'), join(logs, 'transcript.jsonl')])
    .find((path) => existsSync(path))
}

/** The Antigravity App and CLI, through their local servers, their agentapi program and their transcript files. */
export const antigravity: Provider = {
  name: 'antigravity',

  self: (env) => env.ANTIGRAVITY_CONVERSATION_ID || undefined,

  async list(onProblem) {
    const result = await searchOnce()
    if (!result) throw new CrosstalkError(NOT_RUNNING, EXIT.unavailable)
    // A contested conversation is not in the list, and its title could also be the title of one that is.
    if (onProblem) [...result.problems, ...result.contested.map((id) => `antigravity:${id} is not in the list. ${CONTESTED}`)].forEach(onProblem)
    return result.routes.map(({ session }) => session)
  },

  unreachable,

  find: (idStart) =>
    [...new Set([app, agy].flatMap(({ folder }) => ifPresent(() => readdirSync(join(folder, 'brain'))) ?? []))].filter(
      (id) => id.startsWith(idStart) && transcriptPath(id),
    ),

  read(id) {
    const path = transcriptPath(id)
    if (!path) throw new CrosstalkError(`antigravity:${id} has no transcript.`, EXIT.unavailable)
    return readAntigravity(path)
  },

  send: (id, text) =>
    deliver(id, async (server) => {
      const { response, error } = await agentapi(server, ['send-message', id, text])
      return response?.sendMessage && !error ? { delivered: true } : { delivered: false, reason: error }
    }),

  // The official way, `agentapi send-message --as-user`, is only for add-ons of the App.
  sendAsUser: (id, text) =>
    deliver(id, async (server) => {
      const answer = await callServer(server, 'SendUserCascadeMessage', { cascadeId: id, items: [{ text }] })
      return answer ? { delivered: true } : { delivered: false, reason: `The ${server.program.name} has ended.` }
    }),
}
