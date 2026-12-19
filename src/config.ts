import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CrosstalkError, EXIT, type ProviderName } from './types.ts'

/** The folder for the settings, the loop limit and the messages that wait for the Claude Code plugin. */
export const stateFolder = join(process.env.LOCALAPPDATA ?? join(homedir(), '.local', 'state'), 'crosstalk')

/** `agent`: the message says that an agent wrote it. `user`: the receiver gets the text as the words of its user. */
export type Author = 'agent' | 'user'

function check(value: unknown, source: string): Author {
  if (value === 'agent' || value === 'user') return value
  throw new CrosstalkError(`${source} must be "agent" or "user".`, EXIT.usage)
}

/** The flag decides, then the setting for the provider, then the setting for all providers. Without them it is `agent`. */
export function authorFor(provider: ProviderName, flag: string | undefined, folder = stateFolder): Author {
  if (flag !== undefined) return check(flag, '--as')
  const path = join(folder, 'config.json')
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return 'agent'
  }
  let sendAs: unknown
  try {
    sendAs = JSON.parse(text).sendAs
  } catch (error) {
    throw new CrosstalkError(`${path} is not valid JSON: ${(error as Error).message}`, EXIT.usage)
  }
  if (sendAs !== null && typeof sendAs === 'object') {
    const perProvider = sendAs as Record<string, unknown>
    sendAs = perProvider[provider] ?? perProvider.default
  }
  return sendAs === undefined ? 'agent' : check(sendAs, `"sendAs" in ${path}`)
}
