/** The result of a file operation, or undefined when the file or folder is not there. Every other error stays an error. */
export function ifPresent<T>(operation: () => T): T | undefined {
  try {
    return operation()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

const RETRIES = 10
const RETRY_MS = 10

/**
 * As `ifPresent`, for an item that another program can remove at the same time.
 * Windows can give EPERM or EBADF for it until it is gone, so only an error that stays is a missing permission.
 */
export function ifNotRemoved<T>(operation: () => T): T | undefined {
  for (let retry = 0; ; retry++) {
    try {
      return ifPresent(operation)
    } catch (error) {
      if (retry === RETRIES || !['EPERM', 'EBADF'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS)
    }
  }
}
