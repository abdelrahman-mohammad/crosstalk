import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CrosstalkError, EXIT, type Delivery } from './types.ts'

/** The most messages between two sessions, both directions together, in `WINDOW_MS`. */
export const MAX_MESSAGES = 20
/** The time that the limit looks back. */
export const WINDOW_MS = 10 * 60_000

const UNDO = 'undo'

/**
 * Stops two agents that answer each other without an end.
 *
 * Each pair has one small file. A message adds the line `<time> <id>` before its delivery, and the line `undo <id>` when it
 * was not delivered. The order of the lines decides which messages are in the limit, so commands that run at the same time
 * agree on it. Nothing removes lines, because that could remove the line of another command that just started.
 */
export class LoopLimit {
  folder: string
  constructor(folder: string) {
    this.folder = folder
  }

  private file(a: string, b: string): string {
    const pair = [a, b].sort().join(' ')
    return join(this.folder, `${createHash('sha256').update(pair).digest('hex').slice(0, 32)}.log`)
  }

  /** The ids of the messages that count, oldest first. A line from an older version has only a time. */
  private counted(file: string, now: number): (string | undefined)[] {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const lines = text.split('\n').map((line) => line.split(' '))
    const undone = new Set(lines.filter(([first]) => first === UNDO).map(([, id]) => id))
    return lines.filter(([time, id]) => Number(time) > now - WINDOW_MS && !(id && undone.has(id))).map(([, id]) => id)
  }

  /** Without the line the message counts for 10 minutes. That is safe, and an error here would hide why the message was not delivered. */
  private undo(file: string, id: string): void {
    try {
      appendFileSync(file, `${UNDO} ${id}\n`)
    } catch {}
  }

  /** Adds the line of the message, and says if the message is in the limit. When it is not, the line does not count. */
  private take(file: string, id: string, now: number): boolean {
    try {
      // A full limit adds no line, so an agent that tries again and again does not make the file grow.
      if (this.counted(file, now).length >= MAX_MESSAGES) return false
      mkdirSync(this.folder, { recursive: true })
      appendFileSync(file, `${now} ${id}\n`)
      const place = this.counted(file, now).indexOf(id)
      if (place >= 0 && place < MAX_MESSAGES) return true
    } catch (error) {
      this.undo(file, id)
      throw new CrosstalkError(`Not sent: the messages cannot be counted. ${(error as Error).message}`, EXIT.notDelivered)
    }
    this.undo(file, id)
    return false
  }

  /** Counts the message, then runs `send`. The message does not count when `send` does not deliver it. */
  async deliver(a: string, b: string, send: () => Promise<Delivery>, now = Date.now()): Promise<Delivery> {
    const file = this.file(a, b)
    const id = randomUUID()
    if (!this.take(file, id, now)) throw refused()
    let isDelivered = false
    try {
      const delivery = await send()
      isDelivered = delivery.delivered
      return delivery
    } finally {
      if (!isDelivered) this.undo(file, id)
    }
  }
}

function refused(): CrosstalkError {
  const minutes = WINDOW_MS / 60_000
  return new CrosstalkError(
    `Not sent: ${MAX_MESSAGES} messages went between these two sessions in the last ${minutes} minutes. Stop, and tell your user.`,
    EXIT.notDelivered,
  )
}
