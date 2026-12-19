// The transcript readers. They have no link to the commands, so other projects can import them.
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import type { Entry } from './types.ts'

export type { Entry, EntryKind } from './types.ts'

type Json = Record<string, any>
type Parsed = Omit<Entry, 'cursor'>

async function* readLines(path: string, parse: (record: Json) => Parsed[]): AsyncGenerator<Entry> {
  let line = 0
  let unreadable = 0
  for await (const text of createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity })) {
    line++
    // Only a bad line with more lines after it is damage. A bad last line is one that the agent still writes.
    if (unreadable) {
      yield { cursor: unreadable, kind: 'system', text: `Line ${unreadable} of the transcript is not readable.` }
      unreadable = 0
    }
    if (!text.trim()) continue
    let record: Json
    try {
      record = JSON.parse(text)
    } catch {
      unreadable = line
      continue
    }
    for (const entry of parse(record)) yield { cursor: line, ...entry }
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block: Json) => (block.type === 'text' ? block.text : block.type === 'image' ? '[image]' : ''))
    .filter(Boolean)
    .join('\n')
}

/** Reads `~/.claude/projects/<folder>/<sessionId>.jsonl`. */
export function readClaude(path: string): AsyncGenerator<Entry> {
  // Claude Code can write the same message or tool call in more than one record.
  const seen = new Set<string>()
  const isNew = (key: string | undefined) => {
    if (!key) return true
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }

  const turn = (time: string, content: unknown, origin: Json | undefined, isMeta: boolean): Parsed[] => {
    const text = origin?.body ?? textOf(content)
    if (!text) return []
    if (origin?.kind === 'peer') return [{ time, kind: 'peer', text }]
    const isPerson = origin ? origin.kind === 'human' : !isMeta && !/^<(command|local-command)-/.test(text)
    return [{ time, kind: isPerson ? 'user' : 'system', text }]
  }

  return readLines(path, (record) => {
    if (record.isSidechain || !isNew(record.uuid)) return []
    const time = record.timestamp
    // A message that arrives while Claude works is in an attachment, not in a user record.
    if (record.type === 'attachment' && record.attachment?.type === 'queued_command') {
      return turn(time, record.attachment.prompt, record.attachment.origin, !!record.attachment.isMeta)
    }
    const content = record.message?.content
    if (record.type === 'assistant') {
      if (!Array.isArray(content)) return []
      const model = record.message.model
      return content.flatMap((block: Json): Parsed[] => {
        if (block.type === 'text' && block.text) {
          return [{ time, kind: record.isApiErrorMessage ? 'error' : 'assistant', text: block.text, model }]
        }
        if (block.type === 'tool_use' && isNew(`call ${block.id}`)) {
          return [{ time, kind: 'tool_call', text: JSON.stringify(block.input), tool: { id: block.id, name: block.name }, model }]
        }
        return []
      })
    }
    if (record.type !== 'user') return []
    const results: Json[] = Array.isArray(content) ? content.filter((block: Json) => block.type === 'tool_result') : []
    if (results.length) {
      return results
        .filter((block) => isNew(`result ${block.tool_use_id}`))
        .map((block) => ({
          time,
          kind: 'tool_result',
          text: textOf(block.content),
          tool: { id: block.tool_use_id, failed: block.is_error === true },
        }))
    }
    return turn(time, content, record.origin, !!(record.isMeta || record.isCompactSummary))
  })
}

/** Reads `<app data>/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl`. */
export function readAntigravity(path: string): AsyncGenerator<Entry> {
  // Results have no call id, and the results of parallel calls are not always in call order.
  // So a result gets a tool name only when the step before it made exactly one call.
  let onlyCall: string | undefined

  return readLines(path, (record) => {
    const time = record.created_at
    const text: string = record.content ?? ''
    switch (record.type) {
      case 'USER_INPUT':
        return [{ time, kind: 'user', text: /^<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(text)?.[1] ?? text }]
      case 'PLANNER_RESPONSE': {
        const calls: Json[] = record.tool_calls ?? []
        const model = record.model
        onlyCall = calls.length === 1 ? calls[0]!.name : undefined
        const answer: Parsed[] = text ? [{ time, kind: 'assistant', text, model }] : []
        return answer.concat(
          calls.map((call) => ({ time, kind: 'tool_call', text: JSON.stringify(call.args ?? {}), tool: { name: call.name }, model })),
        )
      }
      case 'GENERIC': {
        const exitCode: number | undefined = record.exit_code
        const name = onlyCall
        onlyCall = undefined
        const failed = record.status === 'ERROR' || !!exitCode
        return [{ time, kind: 'tool_result', text: record.error ?? text, tool: { name, failed, exitCode } }]
      }
      case 'ERROR_MESSAGE':
        return [{ time, kind: 'error', text: record.error ?? text }]
      case 'SYSTEM_MESSAGE': {
        // Background notices also have sender=system, so only the crosstalk header makes those a peer message.
        const message = /\[Message\] timestamp=\S+ sender=(\S+) priority=\S+ content=([\s\S]*?)\n?<\/SYSTEM_MESSAGE>/.exec(text)
        const isPeer = message && (message[1] !== 'system' || message[2]!.startsWith('[crosstalk]'))
        return [isPeer ? { time, kind: 'peer', text: message[2] } : { time, kind: 'system', text }]
      }
      case 'CHECKPOINT':
        return [{ time, kind: 'system', text }]
      default:
        return []
    }
  })
}
