# crosstalk

Lets AI coding agents from different providers talk to each other on one machine: list the running sessions, read the conversation of another session, and send a message to it. Phase 1 connects Claude Code and the Antigravity App on Windows, in both directions. Codex comes later.

```text
crosstalk list
crosstalk read antigravity:"Fix the build" --last 5
crosstalk send claude:3f2a9c1e "The build is green. Can you review the branch?"
```

`crosstalk help` shows all options. The receiver sees who sent the message and the command for a reply. A message always arrives as a message from another agent, never as the user.

## Setup

It needs Node 24 or later, Claude Code and the Antigravity App. Tested with Node 26, Claude Code 2.1.353 and Antigravity 2.42.0.

```text
npm install
npm link
```

`npm link` puts `crosstalk` on the path. To tell the agents about it, link `skills/crosstalk` into `~/.claude/skills`, and add that folder to `~/.gemini/config/skills.json` for Antigravity. If the permission preset of Antigravity is not Turbo, add the allow rule `command(crosstalk)`. If Claude Code sessions hold the messages for approval, set `crossSessionInbound` to `accept` in the Claude Code user settings.

## Development

- `npm run check` does the type check, and `npm test` runs the tests with invented transcripts.
- `npm run test:live` starts one small session in each agent, sends messages in both directions and removes both sessions. Run it after an update of Claude Code or Antigravity.
- Other projects can read transcripts with `import { readClaude, readAntigravity } from 'crosstalk/reader'`.

The design and the reasons are in [docs/design.md](docs/design.md).
