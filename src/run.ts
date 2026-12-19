import { execFile } from 'node:child_process'

/** Runs a program without a shell, so that message text is never read as a command. */
export function run(file: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<{ code: number | string; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { env, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error ? (error.code ?? 'timeout') : 0, stdout, stderr })
    })
    child.stdin?.end()
  })
}
