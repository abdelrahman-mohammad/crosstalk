# Design

What crosstalk relies on in each agent, and why each route was selected. **Documented** means that a vendor page says it, **tested** means seen on Windows 11 on 2026-12-19, **assumed** means neither. Versions: Claude Code 2.1.353, Antigravity App 2.42.0, Codex CLI 0.177.3.

Not in scope: to start or own sessions, to relay between machines, a user interface, telemetry.

## Principles

- **A CLI, not an MCP server.** Every agent has a shell, and the shell gives the identity of the sender with no configuration. An MCP server needs registration in each application and puts its tool text in each session.
- **TypeScript on Node.** The Claude Code mod must be JavaScript or TypeScript. Node runs TypeScript directly, so there is no build step. The program must run from a clone, because Node does not run TypeScript files in `node_modules`.
- **Only what the vendor ships.** crosstalk does not write to a private pipe or change a transcript.
- **One file for each provider**, behind the `Provider` interface in `src/types.ts`.

## Commands

`crosstalk help` shows the options. Behavior that it does not show:

- `send` finds only running sessions. `read` also finds ended ones, by id.
- The start of an id needs 6 characters or more. If more than one session agrees, the command lists them and stops.
- "Delivered" means that the message is in the queue of the receiver, not that the agent read it.
- A file or folder that disappears during a search counts as not there. Windows can give `EPERM` for a folder that is being removed, and "not found" 10 ms later at most (tested), so the search tries again for about 100 ms. Any other error, or an error that stays, while crosstalk reads a folder, also through a link, stops the search of that provider. A transcript without permission is found, and crosstalk shows the error when it reads it.
- There is no blocking wait. A reply is a new message in the other direction.

## Messages

The sender comes from the environment (tested): `CLAUDE_CODE_SESSION_ID`, `ANTIGRAVITY_CONVERSATION_ID` or `CODEX_SESSION_ID`. If more than one is set, the command asks for `--from`, which can only select one of them. If none is set, as for a person or a script, `--from` can name any running session.

The header is necessary. In Claude Code, the built-in reply address points to a process that has ended. Antigravity names no sender. Codex shows the message as a user message.

The second line says that the sender does not see the conversation, because a receiver often wrote its answer there and did not send it. Answers sent by Claude Haiku at low effort, 10 runs for each wording (tested): 0 with only "To reply:" and the command, 7 with "It does not see your conversation" and the command, 9 with the current line.

`--as user`, or `sendAs` in `config.json`, removes the header. The flag decides before the setting. crosstalk does not refuse it for any sender, because the user decides which authority the agents have. If an agent has no way to do it, the command fails and never changes to the other mode.

Limits:

- 20 messages in 10 minutes between two sessions. Claude Code limits loops for each sender, but each crosstalk message comes from a new process, so that limit probably does not see a loop (assumed). A message counts from before its delivery, so messages that start at the same time cannot all pass. If it is not delivered, it does not count. A command that is stopped during the delivery counts, because the message can be in the queue. The counter is one file for each pair in `%LOCALAPPDATA%/crosstalk/`. It holds times and random ids, not text, and its name is a hash of the two addresses. crosstalk never makes the file shorter, because that could remove the line of a command that just started.
- 20,000 characters, because a Windows command line ends at about 32,000.
- Programs start without a shell, so message text is never read as a command.
- Each agent program starts with its full path, from the absolute folders of `PATH` or from its default folder.

## Claude Code

### List

`claude agents --json` (documented). It also gives the local sessions of the desktop app (tested), but no cloud sessions. A row without a `pid` is a stopped session and is left out.

### Send

| Route | Result | Decision |
| --- | --- | --- |
| A mod that calls `$.session.send` in a `claude -p` run | Documented. Tested with idle, busy and stopped sessions. 1.9 s, no model, no tokens | **Use** |
| A plugin in the receiving session that calls `$.prompt.submit` with `asUser: true` | Documented and tested. The user must install `receiver/` | **Use for `--as user`** |
| The named pipe of the session | The message format is not documented | No |
| `claude --resume <id> "<text>"` | Only for background sessions, and only from a real terminal | No |
| Channels | The session must start with a flag | No |
| `asyncRewake` hook | Needs a hook in each session before the message comes | No |
| Agent SDK | Cannot attach to a session of another process | No |

```text
claude -p "/crosstalk-send <sessionId> <text>" -n "<sender name>" --plugin-dir <repo>/mod --setting-sources "" --strict-mcp-config --tools "SendMessage" --no-session-persistence
```

- `--plugin-dir` loads the mod for this run only, and `--setting-sources ""` keeps the hooks and plugins of the user out of it.
- Without `SendMessage` in `--tools`, the send is refused.
- The receiver sees a peer message that cannot approve a permission.
- A receiver that bypasses permission prompts holds the message for approval, unless `crossSessionInbound` is `accept` (documented). A held message still gives `isDelivered: true`, so crosstalk prints a warning. It must not pretend to have a higher permission mode to avoid this.

For `--as user`, crosstalk writes the text to `inbox/<sessionId>/` in the state folder. The plugin looks there every second, removes the file, submits the text and writes a result file. If there is no result in 10 seconds, the command fails. Only the plugin that removes the file submits the text, so a message never arrives two times. In a busy session, a later refusal is not reported. Claude Code refuses a text that starts with `/`, so a message cannot run a slash command.

### Read

Transcripts are in `~/.claude/projects/<folder>/<sessionId>.jsonl`. The format is internal and can change. The Agent SDK is the documented way, but it returns only the messages after the last context compaction (46 of 545 tool calls in a test).

- Use only `user` and `assistant` records and compaction marks. Ignore types that are not known.
- One message can be in more than one record. Count a tool call by its id.
- `origin.kind` shows who wrote a user turn: `human`, `peer` or `task-notification`.
- A message that arrives while Claude works is an `attachment` of type `queued_command`.
- A tool failure is a `tool_result` with `is_error: true`.

## Antigravity

### Connection

The App writes its process id, port and token to `~/.gemini/antigravity/daemon/hub_<port>.json`. Old files stay after a restart, so use the newest one whose process is alive. Never print the token.

### List

`ListConversations` and `GetConversation` of `product.v1.ConversationService` on the local port. Tested, **not documented**.

### Send

| Route | Result | Decision |
| --- | --- | --- |
| `language_server.exe agentapi send-message` | Documented for sidecars. Tested outside one, with `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` in the environment | **Use** |
| `SendUserCascadeMessage` on the local port | Tested, **not documented**. In a busy conversation the text goes into the running answer, and the agent can drop its work | **Use for `--as user`** |
| `agentapi send-message --as-user` | Refused outside a sidecar | No |
| `agy -p --conversation` or `agy acp` | Each starts its own process with its own conversations | No |

The App holds a message until the current answer ends. If two messages wait, the agent gets both in one turn and can answer only one of them.

### Read

`~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` (documented) works when the App is closed. `transcript_full.jsonl` beside it has the long fields without cuts (tested, **not documented**). Some conversations have no transcript (3 of 59 in a test).

A tool result has no call id, and the results of parallel calls are not always in call order. So a result has a tool name only when its step made one call.

### Antigravity CLI (`agy`)

A part of the provider `antigravity`, as `codex` covers the Codex App and CLI. The ids are unique, the methods and the transcripts are the same, and only the data folder is different. Tested with `agy` 1.6.1 in a separate home folder; **not documented** unless it says so.

- **Connection:** each session in a terminal runs its own local server and writes `~/.gemini/antigravity-cli/daemon/cli_<port>.json`, in the form of the App. `agy server start` runs one shared server for the sessions that start with `--server`, and it writes the same file. Old files stay, so the process must be alive and the port must answer. `agy.exe` contains `agentapi`, so the App is not necessary.
- **Open conversations:** a process keeps `presence/<id>.lock` locked while it has the conversation open. A read of it fails with `EBUSY`, as in Codex. This is necessary, because each server lists all saved conversations.
- **The owner must get the message.** Another server also accepts it, but it loads a second copy and writes into the same conversation. The Windows Restart Manager (documented) names each process that has the lock file open, not only the one that holds the lock. A session had exactly one such process (tested idle and busy, with the shared server and with its own), so crosstalk sends only through the server of that process. If it has no server, or if more than one process has the file open, `send` fails. A virus scanner or another crosstalk command can open the file for a short time, so the error says to try again. `list` gives a warning for such a conversation, and `send` then accepts only a full id, because the title could also name the missing one.
- **The search for the owner** starts Windows PowerShell, because Node cannot call the Restart Manager. It runs at most one time in a command, for all locked conversations together, and only when an `agy` server answers. PowerShell compiles the call, which took 1 second, and a minute when the computer was very busy. The same call without a compiler was blocked by a virus scanner. If the search fails, `list` shows the App sessions and a warning, and `send` accepts only the full id of a session that it found.
- **A conversation that closes after the search:** crosstalk looks at the lock again before it sends. If the conversation moves to another process in the short time before that, crosstalk does not see it.
- **State:** the list of a server can have an old state for a conversation of another process, so one server that says "running" is sufficient for `busy`.
- **`agy -p`:** holds the lock but has no server, so it can be read and can send, but cannot get a message or a reply.
- **Sandbox and allow rule:** in its default mode `auto`, `agy` runs a command in its sandbox, where Node cannot read the files of crosstalk, and decides by itself about a command outside it (documented). There it ran a harmless command without a question and without an allow rule (tested), so a test in this mode says nothing about a rule. In the modes that ask, an allow rule answers the question. On Windows a rule must match the full command line, in the CLI and in the App (documented), so `command(crosstalk)` is not sufficient. With `.*` in a `regex:` rule, `crosstalk list; <other command>` would also match, so the rule in the README refuses such characters. The live test reads this rule from the README and sets the mode that asks: `crosstalk` ran without a question, and a line with a second command before or after it did not run. In the App the rule is **not tested**.
- **Sender and transcripts:** as in the App, below the other data folder (documented).

## Codex

The App, the CLI and the IDE extension share one program and one folder, `~/.codex` or `CODEX_HOME`.

### List

A Codex process keeps `~/.codex/thread-writer-locks/<thread>.lock` locked while it has the thread open. On Windows a read of it fails with `EBUSY` (tested, **not documented**, seen in the source). `thread/list` of a short `codex app-server` run gives title, folder and time (documented). The state comes from the transcript, so a thread that waits for an approval shows `busy`.

### Send

| Route | Result | Decision |
| --- | --- | --- |
| `codex queue --thread <id> --message <text>` | In the help of the CLI, **not on the documentation pages**. Tested with idle and busy threads and in the App. Each process looks at the queue every 10 seconds | **Use** |
| `turn/start` through an own `codex app-server` | A thread has one writer: the process that has it open (seen in the source) | No |
| `thread/inject_items` | Starts no turn, and only for a thread of the same server | No |
| `codex exec resume <id>` | Also needs to be the one writer (assumed) | No |

- The queue has no field for another author, so the header is the only mark. It has an effect: in a test, an agent refused to run a command outside its sandbox because another agent asked for it.
- If the thread closes first, the message starts a turn when somebody opens the thread again.
- `crosstalk send` must run outside the Codex sandbox, with an approval or a rule.

### Read

Transcripts are in `~/.codex/sessions/<date>/rollout-<time>-<thread>.jsonl`, and old ones are compressed to `.jsonl.zst`. The documents call the path unstable.

- Use `item_completed` events. A `response_item` with the role `user` can be text that Codex added.
- After an undo, the thread continues in a new file. Its first record gives the older file and the first record number that is not valid any more.
- Record numbers are used again after an undo, so the cursor is the time of the record.
- Very old threads do not have these events. `codex migrate-rollouts` converts them.

## Reader module

Other projects can import the parsers, which have no link to the commands: `import { readClaude, readAntigravity, readCodex } from 'crosstalk/reader'`. All give the `Entry` type from `src/types.ts`. The cursor is the line number, and for Codex the time.

## Not tested

- A thread in the Codex IDE extension.
- A message that the receiver holds for approval.
- An Antigravity conversation that waits for a permission, or that was not opened since the App started.
- `agy` with its usual home folder and settings, and the effect of a message on its screen.
- `crosstalk send` inside the sandbox of the Antigravity App or Codex.

## Sources

- Claude Code: [cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging), [mods API](https://code.claude.com/docs/en/plugins/mods/api), [sessions](https://code.claude.com/docs/en/sessions), [channels](https://code.claude.com/docs/en/channels), [hooks](https://code.claude.com/docs/en/hooks)
- Antigravity: [sidecars and agentapi](https://antigravity.google/docs/sidecars), [hooks](https://antigravity.google/docs/hooks), [headless mode](https://antigravity.google/docs/cli/headless/), [ACP](https://antigravity.google/docs/ide/extensions/acp/), [permissions](https://antigravity.google/docs/permissions)
- Codex: [app-server](https://developers.openai.com/codex/app-server), [rules](https://developers.openai.com/codex/rules), [skills](https://developers.openai.com/codex/skills), [source](https://github.com/openai/codex) (`ext/queue`, `rollout/src/writer_lock.rs`)
