import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { isLocked, lockOwners } from '../src/lock.ts'

const folder = mkdtempSync(join(tmpdir(), 'crosstalk-lock-'))
after(() => rmSync(folder, { recursive: true }))

const file = (name: string): string => {
  const path = join(folder, name)
  writeFileSync(path, '')
  return path
}

test('names the process that keeps a file locked, and no process for a free or missing file', { skip: process.platform !== 'win32' }, async () => {
  // A name that would be code if the script contained it.
  const locked = file(`$(exit 7)'; exit 8 #\u00e4.lock`)
  const holder = spawn('powershell', ['-NoProfile', '-Command', "$file = [IO.File]::Open($env:LOCKED, 'Open', 'ReadWrite', 'None'); 'ready'; [Console]::Read()"], {
    env: { ...process.env, LOCKED: locked },
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  })
  try {
    await once(holder.stdout, 'data')
    assert.equal(isLocked(locked), true)
    assert.deepEqual(await lockOwners([file('free.lock'), locked, join(folder, 'missing.lock')]), [[], [holder.pid], []])
  } finally {
    const ended = once(holder, 'exit')
    holder.kill()
    await ended
  }
  assert.equal(isLocked(locked), false)
})
