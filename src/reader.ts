// The transcript readers. They have no link to the commands, so other projects can import them.
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream'
import { createZstdDecompress } from 'node:zlib'
import type { Entry } from './types.ts'

export type { Entry, EntryKind } from './types.ts'

type Json = Record<string, any>
/** A parser gives a cursor only when the line number is not sufficient. */
type Parsed = Omit<Entry, 'cursor'> & { cursor?: number }

function open(path: string): NodeJS.ReadableStream {
  const file = createReadStream(path)
  // The returned stream gets the error too, so the callback has nothing to do.
  return path.endsWith('.zst') ? pipeline(file, createZstdDecompress(), () => {}) : file
}

async function* readLines(path: string, parse: (record: Json) => Parsed[]): AsyncGenerator<Entry> {
  let line = 0
  let unreadable = 0
  for await (const text of createInterface({ input: open(path), crlfDelay: Infinity })) {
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
    // A plugin can submit a prompt as the user: that is how `crosstalk send --as user` arrives.
    const isPerson = origin ? origin.kind === 'human' || !!origin.asUser : !isMeta && !/^<(command|local-command)-/.test(text)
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

/** The file that a Codex transcript continues, and the first record number of that file that is not part of it. */
export async function codexBase(path: string): Promise<{ file: string; before: number } | undefined> {
  for await (const line of createInterface({ input: open(path), crlfDelay: Infinity })) {
    const base = JSON.parse(line).payload?.history_base
    return base && { file: base.thread_id, before: base.end_ordinal_exclusive }
  }
}

const textsOf = (content: Json[] = []) => content.map(({ type, text }) => text ?? `[${type}]`).join('\n')

/** What a Codex tool step did and gave back. Undefined for an item that is not a tool step. */
function codexTool(item: Json): { name: string; input: unknown; output?: string } | undefined {
  switch (item.type) {
    case 'CommandExecution':
      return { name: 'command', input: item.command, output: item.aggregated_output ?? [item.stdout, item.stderr].filter(Boolean).join('\n') }
    case 'McpToolCall':
      return { name: `${item.server}.${item.tool}`, input: item.arguments, output: item.error?.message ?? textsOf(item.result?.content) }
    case 'FileChange':
      return { name: 'file_change', input: Object.keys(item.changes), output: item.stderr || item.stdout }
    case 'DynamicToolCall':
    case 'CollabAgentToolCall':
      return { name: item.tool, input: item.arguments ?? item.prompt }
    case 'ImageView':
      return { name: 'image_view', input: item.path }
    case 'WebSearch':
      return { name: 'web.search', input: item.query }
    case 'Extension':
      return { name: item.kind, input: item.query ?? item.revisedPrompt, output: item.savedPath }
  }
}

/** Reads one `~/.codex/sessions/<date>/rollout-<time>-<threadId>.jsonl`, also with `.zst`, up to the record number `before`. */
export function readCodex(path: string, before = Infinity): AsyncGenerator<Entry> {
  let model: string | undefined

  return readLines(path, (record) => {
    if (record.ordinal >= before) return []
    const { timestamp: time, payload } = record
    // Codex uses the same record numbers again after an undo, but the time only grows.
    const step = { cursor: Date.parse(time), time }
    if (record.type === 'turn_context') model = payload.model
    if (record.type !== 'event_msg') return []
    if (payload.type === 'task_complete' && payload.error) return [{ ...step, kind: 'error', text: payload.error.message }]
    if (payload.type === 'turn_aborted') return [{ ...step, kind: 'system', text: `The turn stopped: ${payload.reason}` }]
    if (payload.type !== 'item_completed') return []
    const item: Json = payload.item
    if (item.type === 'UserMessage') {
      const text = textsOf(item.content)
      // Codex does not record who put a message in the queue, so only the crosstalk header makes it a peer message.
      return [{ ...step, kind: text.startsWith('[crosstalk]') ? 'peer' : 'user', text }]
    }
    if (item.type === 'AgentMessage') return [{ ...step, kind: 'assistant', text: textsOf(item.content), model }]
    if (item.type === 'ContextCompaction') return [{ ...step, kind: 'system', text: 'Codex compacted the context.' }]
    const tool = codexTool(item)
    if (!tool) return []
    const { id } = item
    const failed = !!item.error || !!item.failure || /^(failed|declined)$/i.test(item.status ?? '')
    return [
      { ...step, kind: 'tool_call', text: JSON.stringify(tool.input), tool: { id, name: tool.name }, model },
      { ...step, kind: 'tool_result', text: tool.output ?? '', tool: { id, name: tool.name, failed, exitCode: item.exit_code } },
    ]
  })
}
