// The user installs this plugin to let crosstalk put a message into a session as the user's own words.
// src/claude.ts writes <state folder>/inbox/<sessionId>/<name>.txt and waits for <name>.taken or <name>.refused.
async function takeMessages($) {
  const inbox = `${await $.env.get('LOCALAPPDATA')}/crosstalk/inbox/${await $.session.id()}`
  if (!(await $.fs.exists(inbox))) return
  const files = (await $.fs.list(inbox)).map(({ name }) => name).filter((name) => name.endsWith('.txt'))
  for (const file of files.sort()) {
    const text = await $.fs.read(`${inbox}/${file}`)
    // Only the run that removes the file submits the text, so a message never arrives two times.
    await $.fs.remove(`${inbox}/${file}`)
    const submitted = $.prompt.submit({ text, asUser: true }).catch((error) => ({ drop: String(error) }))
    // The call ends when the turn starts, which can take long in a busy session. A refusal comes at once.
    const early = await Promise.race([submitted, $.clock.sleep(300)])
    const name = `${inbox}/${file.slice(0, -'.txt'.length)}`
    if (early?.drop) await $.fs.write(`${name}.refused`, early.drop)
    else await $.fs.write(`${name}.taken`, '')
  }
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    $.clock.every(1000, () => takeMessages($).catch(() => {}))
    return next(e)
  })
}
