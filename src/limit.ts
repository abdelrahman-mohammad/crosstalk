import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CrosstalkError, EXIT } from './types.ts'

/** The most messages between two sessions, both directions together, in `WINDOW_MS`. */
export const MAX_MESSAGES = 20
/** The time that the limit looks back. */
export const WINDOW_MS = 10 * 60_000

/** Stops two agents that answer each other without an end. Each pair has one small file that holds only times. */
export class LoopLimit {
  folder: string
  constructor(folder: string) {
    this.folder = folder
  }

  private file(a: string, b: string): string {
    const pair = [a, b].sort().join(' ')
    return join(this.folder, `${createHash('sha256').update(pair).digest('hex').slice(0, 32)}.log`)
  }

  private recent(file: string, now: number): number[] {
    try {
      return readFileSync(file, 'utf8')
        .split('\n')
        .map(Number)
        .filter((time) => time > now - WINDOW_MS)
    } catch {
      return []
    }
  }

  check(a: string, b: string, now = Date.now()): void {
    if (this.recent(this.file(a, b), now).length >= MAX_MESSAGES) {
      const minutes = WINDOW_MS / 60_000
      throw new CrosstalkError(
        `Not sent: ${MAX_MESSAGES} messages went between these two sessions in the last ${minutes} minutes. Stop, and tell your user.`,
        EXIT.notDelivered,
      )
    }
  }

  record(a: string, b: string, now = Date.now()): void {
    const file = this.file(a, b)
    mkdirSync(this.folder, { recursive: true })
    if (this.recent(file, now).length) appendFileSync(file, `${now}\n`)
    else writeFileSync(file, `${now}\n`)
  }
}
