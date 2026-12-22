import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { join } from 'node:path'

export interface RunResult {
  /** 0 when the program ended well, its exit code, an error name such as ENOENT, or "timeout". */
  code: number | string
  stdout: string
  stderr: string
}

/**
 * The folders of `PATH`, in their order. A `;` in a quoted folder is a part of its name.
 * Quotes enclose a folder only from the start of its entry. An inner quote stays, because a name that is cut there is another folder.
 * A `'` can also be the last character of a folder name, so it goes only when one starts the entry.
 */
export const pathFolders = (): string[] =>
  ((process.env.PATH ?? '').match(/(?:"[^"]*"|'[^']*')[^;]*|[^;]+/g) ?? []).map((entry) => entry.replace(/^'(.*?)'?$|^"?(.*?)"?$/, '$1$2'))

/**
 * Whether a folder names its drive or network share.
 * `isAbsolute` also accepts `\tools`, and `join` changes `\\\tools` to it: both are folders of the current drive.
 */
const isFullPath = (folder: string): boolean => /^([a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(folder)

function isProgram(path: string): boolean {
  try {
    return !statSync(path).isDirectory()
  } catch (error) {
    // Node cannot follow an app alias of Windows and gives this code, but the alias starts as a program.
    return (error as NodeJS.ErrnoException).code === 'EACCES'
  }
}

/**
 * The full path of a program, from the first absolute folder that has it, or undefined when it is not installed.
 * Windows also looks for a bare name in the current folder, so a provider starts a program only with this path.
 */
export function findProgram(name: string, folders = pathFolders()): string | undefined {
  return folders
    .filter(isFullPath)
    .map((folder) => join(folder, `${name}.exe`))
    .find(isProgram)
}

/** Runs a program without a shell, so that message text is never read as a command. No file means that the program is not installed. */
export function run(file: string | undefined, args: string[], env: NodeJS.ProcessEnv = process.env, timeout = 60_000): Promise<RunResult> {
  if (!file) return Promise.resolve({ code: 'ENOENT', stdout: '', stderr: '' })
  return new Promise((resolve) => {
    try {
      const child = execFile(file, args, { env, timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
        resolve({ code: error ? (error.code ?? 'timeout') : 0, stdout, stderr })
      })
      child.stdin?.end()
    } catch (error) {
      // A missing program comes to the callback, but a program that Windows or a virus scanner blocks throws.
      const { code, message } = error as NodeJS.ErrnoException
      resolve({ code: code ?? 'error', stdout: '', stderr: message })
    }
  })
}
