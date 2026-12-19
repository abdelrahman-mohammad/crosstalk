# crosstalk

Lets AI coding agents from different providers talk to each other on one machine: list the running sessions, read the conversation of another session, and send a message to it. It connects Claude Code, the Antigravity App and Codex on Windows, in all directions.

```text
crosstalk list
crosstalk read antigravity:"Fix the build" --last 5
crosstalk send claude:3f2a9c1e "The build is green. Can you review the branch?"
```

`crosstalk help` shows all options. The receiver sees who sent the message and the command for a reply. A message always arrives with a header that says that another agent wrote it.

## Setup

It needs Node 24 or later and at least two of the agents. Tested with Node 26, Claude Code 2.1.353, Antigravity 2.42.0 and Codex CLI 0.177.3. For the Codex App, the `codex` command must also be on the path.

```text
npm install
npm link
```

`npm link` puts `crosstalk` on the path. To tell the agents about it, link `skills/crosstalk` into `~/.claude/skills`, add that folder to `~/.gemini/config/skills.json` for Antigravity, and link it into `~/.agents/skills` for Codex. If the permission preset of Antigravity is not Turbo, add the allow rule `command(crosstalk)`. For Codex, add `prefix_rule(pattern = ["crosstalk", "send"], decision = "allow")` to `~/.codex/rules/default.rules`, or approve each send. If Claude Code sessions hold the messages for approval, set `crossSessionInbound` to `accept` in the Claude Code user settings.

## Development

- `npm run check` does the type check, and `npm test` runs the tests with invented transcripts.
- `npm run test:live` starts one small session in Claude Code and in Antigravity, sends messages in both directions and removes both sessions. `npm run test:live:codex` does the same with Claude Code and Codex. Run them after an update of an agent.
- Other projects can read transcripts with `import { readClaude, readAntigravity, readCodex } from 'crosstalk/reader'`.

The design and the reasons are in [docs/design.md](docs/design.md).
