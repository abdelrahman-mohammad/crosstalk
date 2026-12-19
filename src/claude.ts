import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readClaude } from './reader.ts'
import { run } from './run.ts'
import { CrosstalkError, EXIT, type Provider, type Session, type State } from './types.ts'

const configFolder = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
const projects = join(configFolder, 'projects')
const mod = fileURLToPath(new URL('../mod', import.meta.url))

function projectFolders(): string[] {
  if (!existsSync(projects)) return []
  return readdirSync(projects, { withFileTypes: true })
    .filter((item) => item.isDirectory())
    .map((item) => join(projects, item.name))
}

function transcriptPath(id: string): string | undefined {
  return projectFolders()
    .map((folder) => join(folder, `${id}.jsonl`))
    .find((path) => existsSync(path))
}

function stateOf(row: { state?: string; status?: string }): State {
  if (row.status === 'busy') return 'busy'
  if (row.state === 'blocked') return 'blocked'
  return row.status === 'idle' ? 'idle' : 'unknown'
}

function holdWarning(): string | undefined {
  let value: unknown
  try {
    value = JSON.parse(readFileSync(join(configFolder, 'settings.json'), 'utf8')).crossSessionInbound
  } catch {}
  if (value !== 'accept') {
    return 'crossSessionInbound is not "accept" in the Claude Code user settings, so the session can hold or drop the message.'
  }
}

/** Claude Code, through its own command-line program and its transcript files. */
export const claude: Provider = {
  name: 'claude',

  self: (env) => env.CLAUDE_CODE_SESSION_ID || undefined,

  async list() {
    const { code, stdout, stderr } = await run('claude', ['agents', '--json'])
    if (code !== 0) throw new CrosstalkError(`"claude agents --json" failed (${code}). ${stderr.trim()}`, EXIT.unavailable)
    const rows: any[] = JSON.parse(stdout)
    // A row without a process is a stopped session. It cannot get a message.
    return rows
      .filter((row) => row.pid && row.sessionId)
      .map((row): Session => {
        const path = transcriptPath(row.sessionId)
        const updated = path && statSync(path).mtime.toISOString()
        return { provider: 'claude', id: row.sessionId, title: row.name, state: stateOf(row), folder: row.cwd, updated }
      })
  },

  find(idStart) {
    const files = projectFolders().flatMap((folder) => readdirSync(folder))
    const ids = files.filter((file) => file.endsWith('.jsonl') && file.startsWith(idStart)).map((file) => file.slice(0, -'.jsonl'.length))
    return [...new Set(ids)]
  },

  read(id) {
    const path = transcriptPath(id)
    if (!path) throw new CrosstalkError(`claude:${id} has no transcript.`, EXIT.unavailable)
    return readClaude(path)
  },

  async send(id, text, senderName) {
    const { code, stdout, stderr } = await run('claude', [
      ...['-p', `/crosstalk-send ${id} ${text}`],
      ...['-n', senderName],
      ...['--plugin-dir', mod],
      ...['--setting-sources', ''],
      '--strict-mcp-config',
      ...['--tools', 'SendMessage'],
      '--no-session-persistence',
    ])
    const result = /\{"isDelivered".*\}/.exec(stdout)?.[0]
    if (!result) return { delivered: false, reason: `the delivery run gave no result (${code}). ${(stderr || stdout).trim()}` }
    const { isDelivered, reason } = JSON.parse(result)
    return { delivered: isDelivered, reason, warning: holdWarning() }
  },
}
