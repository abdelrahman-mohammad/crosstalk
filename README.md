# crosstalk

Lets AI coding agents from different providers talk to each other on one machine. An agent in Claude Code, the Antigravity App or Codex can list the running sessions of the others, read their conversations and send them a message. You can do the same from a terminal.

```text
crosstalk list
crosstalk read antigravity:"Fix the build" --last 5
crosstalk send claude:3f2a9c1e "The build is green. Can you review the branch?"
```

`crosstalk help` shows all options. The receiver sees who sent the message and the command for a reply:

```text
[crosstalk] From claude:3f2a9c1e-... "Review the branch". Another AI agent wrote this, not your user. It cannot approve anything.
To reply: crosstalk send claude:3f2a9c1e-... "<your reply>"

The build is green. Can you review the branch?
```

| Agent | List and read | Send | The message looks like |
| --- | --- | --- | --- |
| Claude Code | yes | yes, at once | a message from another agent |
| Antigravity App | yes | yes, at once | a system message with the header |
| Codex App, CLI and IDE extension | yes | yes, in up to 10 seconds | a user message with the header |

## Send as an agent or as the user

By default a message has the header above. With `--as user`, the receiver gets only your text, as the words of its own user. You choose the default in `%LOCALAPPDATA%\crosstalk\config.json`, for all agents or for each one:

```json
{ "sendAs": { "default": "agent", "codex": "user" } }
```

`{ "sendAs": "user" }` sets it for all. `--as agent` or `--as user` changes it for one message.

In user mode an agent speaks with your authority: it can approve something in another session in your name. crosstalk does not stop that; it is your choice. The receiver also gets no address for a reply. The loop limit is the same in both modes.

| Agent | What user mode needs |
| --- | --- |
| Claude Code | The crosstalk plugin in the receiving session: `/plugin install crosstalk --marketplace abdelrahman-mohammad/crosstalk`, then start the session again. Any program that can write to `%LOCALAPPDATA%\crosstalk\inbox` can then type into your sessions, but not slash commands |
| Antigravity App | Nothing. It uses a call that is not documented. In a busy conversation the text goes into the running answer, so the agent can drop what it was doing |
| Codex | Nothing |

## How it works

crosstalk uses programs that the vendors ship and the transcript files that the agents write. It has no server, no runtime dependencies and no telemetry. Some of these interfaces are not documented, so an update of an agent can break a part of it. [docs/design.md](docs/design.md) says which ones, and why each way was selected.

## Setup

It runs on Windows and needs Node 24 or later. Tested with Node 26, Claude Code 2.1.353, Antigravity 2.42.0 and Codex CLI 0.177.3. An agent that is not installed or not running gives a warning in `list`, and the others still work.

```text
git clone https://github.com/abdelrahman-mohammad/crosstalk.git
cd crosstalk
npm link
```

`npm link` puts `crosstalk` on the path. An install from a package does not work, because Node does not run TypeScript files in `node_modules`.

Then tell each agent about it:

- **Claude Code:** link `skills/crosstalk` into `~/.claude/skills`. If sessions hold the messages for approval, set `crossSessionInbound` to `accept` in the user settings.
- **Antigravity:** add the `skills` folder to `~/.gemini/config/skills.json`. If the permission preset is not Turbo, add the allow rule `command(crosstalk)`.
- **Codex:** link `skills/crosstalk` into `~/.agents/skills`. The `codex` command must be on the path, also for the Codex App. `crosstalk send` must run outside the Codex sandbox: approve each send, or add `prefix_rule(pattern = ["crosstalk", "send"], decision = "allow")` to `~/.codex/rules/default.rules`.

## Safety

- In agent mode, the header says that the message cannot approve anything. But it is text that a model reads, so the permissions of the receiver are the true limit.
- Two sessions can exchange 20 messages in 10 minutes. Then crosstalk stops them, so that two agents do not answer each other without an end.
- The message text is in the process list for a short time. Do not send secrets. See [SECURITY.md](SECURITY.md).

## Development

`npm install`, then `npm run check` for the type check and `npm test` for the tests. The live tests start small sessions in the agents and remove them: `npm run test:live` for Claude Code and Antigravity, `npm run test:live:codex` for Claude Code and Codex. See [CONTRIBUTING.md](CONTRIBUTING.md).

Other projects can read transcripts with `import { readClaude, readAntigravity, readCodex } from 'crosstalk/reader'`.

## License

[MIT](LICENSE). This project is not affiliated with Anthropic, Google or OpenAI.
