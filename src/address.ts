import { CrosstalkError, EXIT, type Provider, type Session } from './types.ts'

const MIN_ID_START = 6

/** Splits `<provider>:<id or title>`. */
export function parseAddress(address: string, providers: Provider[]): { provider: Provider; target: string } {
  const colon = address.indexOf(':')
  const provider = providers.find(({ name }) => name === address.slice(0, colon))
  const target = address.slice(colon + 1).trim()
  if (!provider || !target) {
    const forms = providers.map(({ name }) => `${name}:<id or title>`).join(' or ')
    throw new CrosstalkError(`"${address}" is not an address. Use ${forms}. "crosstalk list" shows them.`, EXIT.usage)
  }
  return { provider, target }
}

/** Finds the one session that the text names: the id, the exact title, or the start of the id. */
export function matchSession(sessions: Session[], target: string): Session | undefined {
  const exact = sessions.find(({ id }) => id === target)
  if (exact) return exact
  const title = target.toLowerCase()
  const matches = sessions.filter(
    (session) => session.title?.toLowerCase() === title || (target.length >= MIN_ID_START && session.id.startsWith(target)),
  )
  if (matches.length > 1) {
    const lines = matches.map((session) => `  ${session.provider}:${session.id}  ${session.title ?? ''}`).join('\n')
    throw new CrosstalkError(`"${target}" is the name of more than one session. Use the id:\n${lines}`, EXIT.usage)
  }
  return matches[0]
}

/** Finds a session that can get a message, or fails with the reason. */
export async function findRunning(address: string, providers: Provider[]): Promise<Session> {
  const { provider, target } = parseAddress(address, providers)
  const session = matchSession(await provider.list(), target)
  if (!session) throw new CrosstalkError(`No running ${provider.name} session is "${target}". "crosstalk list" shows them.`, EXIT.usage)
  return session
}

/** As findRunning, but by id it also finds sessions that have ended. */
export async function findTranscript(address: string, providers: Provider[]): Promise<{ provider: Provider; id: string }> {
  const { provider, target } = parseAddress(address, providers)
  if (target.length >= MIN_ID_START) {
    const ids = provider.find(target)
    if (ids.length > 1) {
      const lines = ids.map((id) => `  ${provider.name}:${id}`).join('\n')
      throw new CrosstalkError(`"${target}" is the start of more than one id:\n${lines}`, EXIT.usage)
    }
    if (ids[0]) return { provider, id: ids[0] }
  }
  return { provider, id: (await findRunning(address, providers)).id }
}
