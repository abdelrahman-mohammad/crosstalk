export type ProviderName = 'claude' | 'antigravity' | 'codex'

/** What a session does now. `blocked` waits for its user; `unknown` is a state that the provider does not explain. */
export type State = 'busy' | 'idle' | 'blocked' | 'unknown'

/** A running session. `updated` is an ISO time. */
export interface Session {
  provider: ProviderName
  id: string
  title?: string
  state: State
  folder?: string
  updated?: string
}

/** Who or what made an entry. `peer` is another agent; `system` is text that the agent program added. */
export type EntryKind = 'user' | 'peer' | 'assistant' | 'tool_call' | 'tool_result' | 'error' | 'system'

/** One message or tool step, in one form for all providers. */
export interface Entry {
  /** The place in the transcript: a line number, or a time for Codex. It only grows, so it stays valid. */
  cursor: number
  time?: string
  kind: EntryKind
  text?: string
  tool?: { id?: string; name?: string; failed?: boolean; exitCode?: number }
  model?: string
}

/** `delivered` means that the message is in the queue of the session, not that the agent read it. */
export interface Delivery {
  delivered: boolean
  reason?: string
  warning?: string
}

/** Everything that the commands need from one agent program. */
export interface Provider {
  name: ProviderName
  /** The session that runs this process, from its environment. */
  self(env: NodeJS.ProcessEnv): string | undefined
  /** The running sessions. `onProblem` gets the reason when a part of them could not be found. */
  list(onProblem?: (problem: string) => void): Promise<Session[]>
  /** Why this saved session cannot get a message, when the provider knows more than that it is not in the last list. */
  unreachable?(idStart: string): string | undefined
  /** The ids of all transcripts that start with this text, also of sessions that have ended. */
  find(idStart: string): string[]
  read(id: string): AsyncGenerator<Entry>
  /** Sends as another agent. The text has the header. */
  send(id: string, text: string, senderName: string): Promise<Delivery>
  /** Sends as the user of the session. The text has no header. */
  sendAsUser(id: string, text: string): Promise<Delivery>
}

/** The exit codes of the command, except 0 for success and 1 for a defect in crosstalk. */
export const EXIT = { usage: 2, notDelivered: 3, unavailable: 4 } as const

/** An error that the user can act on. The command prints the message and uses the exit code. */
export class CrosstalkError extends Error {
  exitCode: number
  constructor(message: string, exitCode: number) {
    super(message)
    this.exitCode = exitCode
  }
}
