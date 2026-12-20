/** The result of a file operation, or undefined when the file or folder is not there. Every other error stays an error. */
export function ifPresent<T>(operation: () => T): T | undefined {
  try {
    return operation()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
