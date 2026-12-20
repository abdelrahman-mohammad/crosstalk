import { execFile } from 'node:child_process'

export interface RunResult {
  /** 0 when the program ended well, its exit code, an error name such as ENOENT, or "timeout". */
  code: number | string
  stdout: string
  stderr: string
}

/** Runs a program without a shell, so that message text is never read as a command. */
export function run(file: string, args: string[], env: NodeJS.ProcessEnv = process.env, timeout = 60_000): Promise<RunResult> {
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
