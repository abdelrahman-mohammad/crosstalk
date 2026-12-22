import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, test } from 'node:test'
import { findProgram } from '../src/run.ts'

const home = fs.mkdtempSync(join(tmpdir(), 'crosstalk-program-'))
const { PATH } = process.env
after(() => fs.rmSync(home, { recursive: true }))
afterEach(() => void (process.env.PATH = PATH))

function folderWith(name: string, ...files: string[]): string {
  const folder = join(home, name)
  fs.mkdirSync(folder, { recursive: true })
  for (const file of files) fs.writeFileSync(join(folder, file), '')
  return folder
}

test('a program comes from the first absolute folder of PATH that has it', (t) => {
  const [empty, first, second] = [folderWith('empty'), folderWith('first', 'tool.exe'), folderWith('second', 'tool.exe')]
  fs.mkdirSync(join(empty, 'tool.exe'))
  // The test runs on the drive of the folder, so that a path without a drive leads to it.
  const cwd = process.cwd()
  process.chdir(home)
  t.after(() => process.chdir(cwd))
  const [drive, path] = [second.slice(0, 2), second.slice(2)]
  // `join` changes a path with three separators at its start to a path without a drive.
  const relative = ['', '.', 'second', `${drive}second`, path, `\\\\${path}`, `//${path}`]
  process.env.PATH = [...relative, join(home, 'nothing'), empty, `"${first}"`, second].join(';')
  assert.equal(findProgram('tool'), join(first, 'tool.exe'))
  assert.equal(findProgram('tool', [second]), join(second, 'tool.exe'))
  assert.equal(findProgram('tool', [`\\\\?\\${second}`]), `\\\\?\\${join(second, 'tool.exe')}`)
  assert.equal(findProgram('other'), undefined)
  delete process.env.PATH
  assert.equal(findProgram('tool'), undefined)
})

test('a quote encloses a folder of PATH only at the start of its entry', () => {
  const [bin, semicolon] = [folderWith('bin', 'tool.exe'), folderWith('three;four', 'tool.exe')]
  const forms: [path: string, folder?: string][] = [
    [bin, bin],
    [`'${bin}'`, bin],
    [`"${bin}"`, bin],
    [`C:\\x;"${semicolon}"`, semicolon],
    [`C:\\x;'${semicolon}'`, semicolon],
    [`C:\\a";${bin};"C:\\c`, bin],
    [`C:\\a";${bin}`, bin],
    [`"${bin};C:\\c`, bin],
    [`${bin}"`, bin],
    // Each of these names another folder than `bin`, or none.
    [`${bin}\\"child`],
    [`${bin}\\"child;"C:\\c"`],
    [`${bin}'`],
  ]
  for (const [path, folder] of forms) {
    process.env.PATH = path
    assert.equal(findProgram('tool'), folder && join(folder, 'tool.exe'), path)
  }
})

test('a link without a target does not hide a program in a later folder', () => {
  const [broken, good] = [folderWith('broken'), folderWith('good', 'tool.exe')]
  fs.symlinkSync(join(home, 'nothing'), join(broken, 'tool.exe'), 'junction')
  assert.equal(findProgram('tool', [broken, good]), join(good, 'tool.exe'))
})

test('an app alias of Windows is a program, although Node cannot follow it', (t) => {
  const refuse = () => {
    throw Object.assign(new Error('EACCES: permission denied, stat'), { code: 'EACCES' })
  }
  const stat = t.mock.method(fs, 'statSync', refuse)
  syncBuiltinESMExports()
  t.after(() => {
    stat.mock.restore()
    syncBuiltinESMExports()
  })
  assert.equal(findProgram('tool', [home]), join(home, 'tool.exe'))
})

test('a program that is only in the current folder counts as not installed', () => {
  const folder = folderWith('current')
  const harmless = join(process.env.SystemRoot!, 'System32', 'hostname.exe')
  for (const name of ['claude.exe', 'codex.exe']) fs.copyFileSync(harmless, join(folder, name))
  const source = (file: string) => JSON.stringify(new URL(`../src/${file}`, import.meta.url))
  const script = `
    const { claude } = await import(${source('claude.ts')})
    const { codex, startCodex } = await import(${source('codex.ts')})
    const failure = ({ message, exitCode }) => [message, exitCode]
    console.log(JSON.stringify([
      await claude.list().catch(failure),
      (await claude.send('id', 'text', 'name')).reason,
      await startCodex().catch(failure),
      (await codex.send('id', 'text', 'name')).reason,
    ]))`
  // With this variable, Windows does not look in the current folder, and the test cannot fail.
  const hidden = /^(NoDefaultCurrentDirectoryInExePath|PATH)$/i
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !hidden.test(name)))
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: folder, env: { ...env, PATH: '' }, encoding: 'utf8' })
  assert.deepEqual(JSON.parse(output), [
    ['"claude agents --json" failed (ENOENT). ', 4],
    'the delivery run gave no result (ENOENT). ',
    ['Codex did not start: spawn codex ENOENT', 4],
    '"codex queue" failed (ENOENT). ',
  ])
})
