import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { stateFolder } from './config.ts'
import { ifNotRemoved, ifPresent } from './files.ts'
import { readClaude } from './reader.ts'
import { findProgram, run } from './run.ts'
import { CrosstalkError, EXIT, type Provider, type Session, type State } from './types.ts'

const configFolder = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
const projects = join(configFolder, 'projects')
const mod = fileURLToPath(new URL('../mod', import.meta.url))
const RECEIVER_TIMEOUT_MS = 10_000

function projectFolders(): string[] {
  return (ifPresent(() => readdirSync(projects, { withFileTypes: true })) ?? [])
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
    const { code, stdout, stderr } = await run(findProgram('claude'), ['agents', '--json'])
    if (code !== 0) throw new CrosstalkError(`"claude agents --json" failed (${code}). ${stderr.trim()}`, EXIT.unavailable)
    const rows: any[] = JSON.parse(stdout)
    // A row without a process is a stopped session. It cannot get a message.
    return rows
      .filter((row) => row.pid && row.sessionId)
      .map((row): Session => {
        const path = transcriptPath(row.sessionId)
        const updated = path && ifNotRemoved(() => statSync(path))?.mtime.toISOString()
        return { provider: 'claude', id: row.sessionId, title: row.name, state: stateOf(row), folder: row.cwd, updated }
      })
  },

  find(idStart) {
    const files = projectFolders().flatMap((folder) => ifNotRemoved(() => readdirSync(folder)) ?? [])
    const ids = files.filter((file) => file.endsWith('.jsonl') && file.startsWith(idStart)).map((file) => file.slice(0, -'.jsonl'.length))
    return [...new Set(ids)]
  },

  read(id) {
    const path = transcriptPath(id)
    if (!path) throw new CrosstalkError(`claude:${id} has no transcript.`, EXIT.unavailable)
    return readClaude(path)
  },

  async send(id, text, senderName) {
    const { code, stdout, stderr } = await run(findProgram('claude'), [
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

  // Only a plugin in the receiving session can submit a prompt as the user. It looks at this folder every second.
  async sendAsUser(id, text) {
    const inbox = join(stateFolder, 'inbox', id)
    const file = join(inbox, `${Date.now()}-${randomUUID()}`)
    mkdirSync(inbox, { recursive: true })
    writeFileSync(`${file}.tmp`, text)
    renameSync(`${file}.tmp`, `${file}.txt`)
    try {
      for (const end = Date.now() + RECEIVER_TIMEOUT_MS; Date.now() < end; await sleep(200)) {
        if (existsSync(`${file}.taken`)) return { delivered: true }
        if (existsSync(`${file}.refused`)) return { delivered: false, reason: readFileSync(`${file}.refused`, 'utf8') }
      }
      const reason = existsSync(`${file}.txt`)
        ? 'the crosstalk plugin is not active in that session. Install it in Claude Code (see the README), or send with --as agent.'
        : 'the crosstalk plugin took the message but gave no result.'
      return { delivered: false, reason }
    } finally {
      for (const end of ['.txt', '.taken', '.refused']) rmSync(file + end, { force: true })
      try {
        rmdirSync(inbox)
      } catch {} // Another message waits there.
    }
  },
}
