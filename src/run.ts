import { execFile } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'

export interface RunResult {
  /** 0 when the program ended well, its exit code, an error name such as ENOENT, or "timeout". */
  code: number | string
  stdout: string
  stderr: string
}

/** The folders of `PATH`, in their order. */
export const pathFolders = (): string[] => (process.env.PATH ?? '').split(';').map((folder) => folder.replaceAll('"', ''))

/** Whether a folder names its drive or network share. `isAbsolute` also accepts `\tools`, a folder of the current drive. */
const isFullPath = (folder: string): boolean => /^([a-z]:[\\/]|[\\/]{2})/i.test(folder)

function isProgram(path: string): boolean {
  try {
    // An app alias of Windows is a link that Node cannot follow, so `existsSync` does not find it.
    return !lstatSync(path).isDirectory()
  } catch {
    return false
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
