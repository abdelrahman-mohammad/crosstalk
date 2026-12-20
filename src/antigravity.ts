import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ifPresent } from './files.ts'
import { readAntigravity } from './reader.ts'
import { run } from './run.ts'
import { CrosstalkError, EXIT, type Provider, type Session, type State } from './types.ts'

const appData = join(homedir(), '.gemini', 'antigravity')
const brain = join(appData, 'brain')
const languageServer = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe')

interface Hub {
  pid: number
  httpPort: number
  csrfToken: string
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The App leaves old files after a restart, so use the newest one whose process is alive. */
function findHub(): Hub {
  const folder = join(appData, 'daemon')
  const files = (ifPresent(() => readdirSync(folder)) ?? []).filter((file) => /^hub_\d+\.json$/.test(file))
  const hub = files
    .flatMap((file) => {
      const path = join(folder, file)
      return ifPresent(() => ({ time: statSync(path).mtimeMs, text: readFileSync(path, 'utf8') })) ?? []
    })
    .sort((a, b) => b.time - a.time)
    .map(({ text }): Hub => JSON.parse(text))
    .find(({ pid }) => isAlive(pid))
  if (!hub) throw new CrosstalkError('The Antigravity App is not running.', EXIT.unavailable)
  return hub
}

/** Calls a method of the local server. These methods are not documented, so an App update can break them. */
export async function callHub(method: 'ListConversations' | 'DeleteConversation' | 'SendUserCascadeMessage', body: object): Promise<any> {
  const { httpPort, csrfToken } = findHub()
  const service = method === 'SendUserCascadeMessage' ? 'exa.language_server_pb.LanguageServerService' : 'product.v1.ConversationService'
  try {
    const response = await fetch(`http://127.0.0.1:${httpPort}/${service}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': csrfToken },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  } catch (error) {
    throw new CrosstalkError(`The Antigravity App did not answer ${method}: ${(error as Error).message}`, EXIT.unavailable)
  }
}

/** Runs the agentapi program of the App. A failure is in `error`; it does not throw for a refused command. */
export async function agentapi(args: string[]): Promise<{ response?: any; error?: string }> {
  const { httpPort, csrfToken } = findHub()
  if (!existsSync(languageServer)) {
    throw new CrosstalkError('The agentapi program of the Antigravity App is not in its default folder.', EXIT.unavailable)
  }
  const env = { ...process.env, ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${httpPort}`, ANTIGRAVITY_CSRF_TOKEN: csrfToken }
  const { code, stdout, stderr } = await run(languageServer, ['agentapi', ...args], env)
  try {
    return JSON.parse(stdout)
  } catch {
    return { error: `agentapi failed (${code}). ${stderr.trim()}` }
  }
}

function transcriptPath(id: string): string | undefined {
  const logs = join(brain, id, '.system_generated', 'logs')
  return [join(logs, 'transcript_full.jsonl'), join(logs, 'transcript.jsonl')].find((path) => existsSync(path))
}

const states: Record<string, State> = { RUN_STATE_RUNNING: 'busy', RUN_STATE_IDLE: 'idle' }

/** The Antigravity App, through its local server, its agentapi program and its transcript files. */
export const antigravity: Provider = {
  name: 'antigravity',

  self: (env) => env.ANTIGRAVITY_CONVERSATION_ID || undefined,

  async list() {
    const body = await callHub('ListConversations', {})
    return (body.conversations ?? []).map((item: any): Session => {
      const uri = item.metadata?.workspaces?.[0]?.workspaceFolderAbsoluteUri
      return {
        provider: 'antigravity',
        id: item.id,
        title: item.annotations?.title ?? item.state?.summary,
        state: states[item.state?.runState] ?? 'unknown',
        folder: uri?.startsWith('file:') ? fileURLToPath(uri) : undefined,
        updated: item.state?.updateTime,
      }
    })
  },

  find: (idStart) => (ifPresent(() => readdirSync(brain)) ?? []).filter((id) => id.startsWith(idStart) && transcriptPath(id)),

  read(id) {
    const path = transcriptPath(id)
    if (!path) throw new CrosstalkError(`antigravity:${id} has no transcript.`, EXIT.unavailable)
    return readAntigravity(path)
  },

  async send(id, text) {
    const { response, error } = await agentapi(['send-message', id, text])
    return response?.sendMessage && !error ? { delivered: true } : { delivered: false, reason: error }
  },

  // The official way, `agentapi send-message --as-user`, is only for add-ons of the App.
  async sendAsUser(id, text) {
    await callHub('SendUserCascadeMessage', { cascadeId: id, items: [{ text }] })
    return { delivered: true }
  },
}
