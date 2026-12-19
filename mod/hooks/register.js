// Loaded by src/claude.ts for one `claude -p "/crosstalk-send <sessionId> <text>"` run. No model turn starts.
export function register(on) {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'crosstalk-send', description: 'Deliver one message to a running session' })
    return next(e)
  })
  on('command.run', { command: 'crosstalk-send' }, async ($, e) => {
    const space = e.args.indexOf(' ')
    const result = await $.session.send({ to: { sessionId: e.args.slice(0, space) }, text: e.args.slice(space + 1) })
    return { text: JSON.stringify(result), exitCode: result.isDelivered ? 0 : 3 }
  })
}
