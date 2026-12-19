import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { readAntigravity, readClaude, type Entry } from '../src/reader.ts'

const folder = mkdtempSync(join(tmpdir(), 'crosstalk-'))
after(() => rmSync(folder, { recursive: true }))

async function readAll(read: (path: string) => AsyncGenerator<Entry>, lines: (object | string)[]): Promise<Entry[]> {
  const path = join(folder, 'transcript.jsonl')
  writeFileSync(path, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n'))
  return Array.fromAsync(read(path))
}

const short = (entries: Entry[]) => entries.map(({ cursor, kind, text }) => [cursor, kind, text])

test('Claude: says who wrote each turn', async () => {
  const entries = await readAll(readClaude, [
    { type: 'mode', mode: 'normal' },
    { type: 'user', uuid: '1', origin: { kind: 'human' }, message: { content: 'hello' } },
    { type: 'user', uuid: '2', isMeta: true, origin: { kind: 'peer', body: 'from a peer' }, message: { content: '<envelope>' } },
    { type: 'user', uuid: '3', origin: { kind: 'task-notification' }, message: { content: 'task done' } },
    { type: 'user', uuid: '4', message: { content: [{ type: 'text', text: 'old record' }, { type: 'image' }] } },
    { type: 'user', uuid: '5', message: { content: '<command-name>/clear</command-name>' } },
    { type: 'user', uuid: '6', isCompactSummary: true, message: { content: 'summary' } },
    { type: 'user', uuid: '7', isSidechain: true, message: { content: 'subagent' } },
  ])
  assert.deepEqual(short(entries), [
    [2, 'user', 'hello'],
    [3, 'peer', 'from a peer'],
    [4, 'system', 'task done'],
    [5, 'user', 'old record\n[image]'],
    [6, 'system', '<command-name>/clear</command-name>'],
    [7, 'system', 'summary'],
  ])
})

test('Claude: finds a message that arrived while the agent worked', async () => {
  const attachment = { type: 'queued_command', prompt: 'stop that', origin: { kind: 'human' } }
  const entries = await readAll(readClaude, [{ type: 'attachment', uuid: '1', attachment }])
  assert.deepEqual(short(entries), [[1, 'user', 'stop that']])
})

test('Claude: counts a tool call once and marks a failure', async () => {
  const call = { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'false' } }
  const result = { type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'exit 1' }
  const entries = await readAll(readClaude, [
    { type: 'assistant', uuid: '1', message: { model: 'm', content: [{ type: 'thinking' }, { type: 'text', text: 'I try.' }, call] } },
    { type: 'assistant', uuid: '2', message: { model: 'm', content: [call] } },
    { type: 'user', uuid: '3', message: { content: [result] } },
    { type: 'user', uuid: '3', message: { content: [result] } },
  ])
  assert.deepEqual(short(entries), [
    [1, 'assistant', 'I try.'],
    [1, 'tool_call', '{"command":"false"}'],
    [3, 'tool_result', 'exit 1'],
  ])
  assert.deepEqual(entries[2]!.tool, { id: 't1', failed: true })
})

test('reports a damaged line, but not a last line that is not complete', async () => {
  const user = { type: 'user', origin: { kind: 'human' }, message: { content: 'hi' } }
  const entries = await readAll(readClaude, [user, '{"type":"us', user, '{"type":"us'])
  assert.deepEqual(short(entries), [
    [1, 'user', 'hi'],
    [2, 'system', 'Line 2 of the transcript is not readable.'],
    [3, 'user', 'hi'],
  ])
})

const systemMessage = (sender: string, content: string) =>
  `Intro.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-01-01T00:00:00Z sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${content}\n</SYSTEM_MESSAGE>`

test('Antigravity: says who wrote each turn', async () => {
  const entries = await readAll(readAntigravity, [
    { type: 'USER_INPUT', content: '<USER_REQUEST>\nhello\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>' },
    { type: 'PLANNER_RESPONSE', content: 'hi', model: 'm' },
    { type: 'SYSTEM_MESSAGE', content: systemMessage('system', '[crosstalk] From claude:1\n\ntext') },
    { type: 'SYSTEM_MESSAGE', content: systemMessage('00000000-0000', 'from a subagent') },
    { type: 'SYSTEM_MESSAGE', content: systemMessage('system', 'task finished') },
    { type: 'ERROR_MESSAGE', error: 'quota' },
    { type: 'NEW_TYPE', content: 'x' },
  ])
  assert.deepEqual(entries.map(({ kind }) => kind), ['user', 'assistant', 'peer', 'peer', 'system', 'error'])
  assert.deepEqual(entries.map(({ text }) => text).slice(0, 4), ['hello', 'hi', '[crosstalk] From claude:1\n\ntext', 'from a subagent'])
})

test('Antigravity: marks failures, and names a result only when its call is certain', async () => {
  const entries = await readAll(readAntigravity, [
    { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: {} }] },
    { type: 'GENERIC', status: 'DONE', exit_code: 1, content: 'bad' },
    { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file' }, { name: 'edit_file' }] },
    { type: 'GENERIC', status: 'ERROR', error: 'not found' },
    { type: 'GENERIC', status: 'DONE', content: 'ok' },
  ])
  const results = entries.filter(({ kind }) => kind === 'tool_result').map(({ tool }) => [tool?.name, tool?.failed])
  assert.deepEqual(results, [['run_command', true], [undefined, true], [undefined, false]])
})
