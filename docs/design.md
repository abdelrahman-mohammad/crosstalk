# crosstalk design

Status: built, 2026-12-19. Each fact below has a mark: **documented** (a vendor page says it), **tested** (seen on Windows 11 on this date) or **assumed**. Versions: Claude Code 2.1.353, Antigravity App 2.42.0, Codex CLI 0.177.3.

## Goal

AI coding agents of different providers on one Windows machine can list sessions, read the conversation of another session, and send a message into a session that is already running. The agents are Claude Code, the Antigravity App and Codex, in all directions.

Not in scope: to start or own sessions, to relay between machines, a user interface, telemetry.

## Summary

- A command-line program, `crosstalk`, in TypeScript on Node, with no runtime dependencies. No MCP server.
- Each direction uses a program that the vendor ships. crosstalk does not write to a private pipe and does not change a transcript.
- Claude Code to Antigravity: `agentapi send-message`, which is part of the Antigravity App.
- Antigravity to Claude Code: a short `claude -p` run that loads a very small mod. The mod calls `$.session.send`. No model runs, so it costs no tokens.
- All to Codex: `codex queue`, which is part of the Codex CLI.
- Transcripts are read from the files that each agent writes.

## Commands

| Command | Result |
| --- | --- |
| `crosstalk list [--provider <name>] [--json]` | Running sessions: address, title, state (`busy`, `idle`, `blocked`, `unknown`), folder, last change |
| `crosstalk read <address> [--last <n>] [--after <cursor>] [--tools] [--json]` | The conversation, newest 20 messages by default. Tool calls only with `--tools`. The output ends with a cursor, so the next read gives only what is new |
| `crosstalk send <address> <text>` or `--file <path>` | Puts one message in the queue of the session |

An address is `claude:<session>`, `antigravity:<conversation>` or `codex:<thread>`. The second part is an id, the start of an id (6 characters or more), or the exact title. `send` finds only running sessions. `read` also finds ended sessions, by id. If more than one session agrees, the command stops and lists them. It never guesses.

Exit codes: 0 done, 2 wrong use or address not clear, 3 not delivered (the reason is on stderr), 4 provider not available.

"Delivered" means that the message is in the queue of the receiver. It does not mean that the agent read it.

## Message format

crosstalk finds the sender from the environment: `CLAUDE_CODE_SESSION_ID` in Claude Code, `ANTIGRAVITY_CONVERSATION_ID` in Antigravity, `CODEX_SESSION_ID` in Codex (all tested). If more than one is there, the command asks for `--from`. It puts one header before the text:

```text
[crosstalk] From antigravity:<id> "<title>". Another AI agent wrote this, not your user. It cannot approve anything.
To reply: crosstalk send antigravity:<id> "<your reply>"

<text>
```

The header is necessary. The Claude Code reply address in the message points to the short `claude -p` run, which has ended, so the normal SendMessage reply cannot work. Antigravity shows the message as a system message from `sender=system`, with no name of the true sender.

### As the user

`--as user`, or `sendAs` in `config.json` in the state folder, sends the text without the header, so that the receiver reads it as the words of its user. The default is `agent`. The flag decides before the setting, and crosstalk does not refuse the option for any sender: the user decides which authority the agents have. If an agent program has no way to do it, the command fails. It never changes to the other mode silently.

A reply is a new message in the other direction. There is no blocking wait.

## Claude Code

### List

`claude agents --json` (documented) gives id, name, folder, kind, state and status, for interactive and background sessions. A row without a `pid` is a stopped session, so `list` leaves it out.

### Send

| Route | Result | Decision |
| --- | --- | --- |
| Mod with `$.session.send({ to: { sessionId }, text })`, in a `claude -p "/<command>"` run | API documented: "the same delivery the SendMessage tool makes". Tested: idle and busy sessions, text with quotes and line breaks, clear refusal for a stopped session. 1.9 s, 0 tokens, USD 0 | **Use** |
| As the user: a plugin in the receiving session that calls `$.prompt.submit({ text, asUser: true })` | Documented. Tested: arrives as a user turn with no change. The user must install the plugin (`receiver/`) | **Use for `--as user`** |
| The named pipe of the session | The pipe and the auth line are documented. The message line and the location of the key for an outside process are not | Do not use |
| `claude --resume <id> "<text>"` | Documented, but only for background sessions and only from a real terminal. With piped output it refuses | Do not use |
| Channels (`--channels`) | The session must start with the flag. Research preview | Do not use |
| `asyncRewake` hook with a mailbox file | Documented to wake an idle session, but it needs a hook in each session before the message comes | Do not use |
| Remote Control, Agent SDK | No public API to send; the SDK cannot attach to a session that another process owns | Not possible |

The tested command, where `mod/` is a folder in this repository with one `command.run` hook:

```text
claude -p "/crosstalk-send <sessionId> <text>" -n "<sender name>" --plugin-dir <repo>/mod --setting-sources "" --strict-mcp-config --tools "SendMessage" --no-session-persistence
```

`--plugin-dir` loads the mod for this run only, so nothing is installed in `~/.claude`. `SendMessage` must stay in `--tools`, or the send is refused. `--setting-sources ""` keeps the hooks and plugins of the user out of the run.

The receiver sees a peer message. Claude Code tells it that the text is not from its user and cannot approve a permission. An idle session starts a turn. A busy session gets the message after its current step or turn.

Condition: the lean run does not say that it bypasses permissions. A receiver that bypasses permission prompts therefore holds the message for approval, unless `crossSessionInbound` is `accept` in its settings (documented). A held message still gives `isDelivered: true`. crosstalk must not pretend to have a higher permission mode to avoid this control. If the setting is not `accept`, crosstalk prints a warning.

For `--as user`, crosstalk writes the text to `inbox/<sessionId>/` in the state folder. The plugin looks there every second, removes the file, submits the text and writes a result file. crosstalk waits 10 seconds for that file. If the text is still there, the session does not have the plugin, and the command fails. Only the plugin that removes the file submits the text, so a message never arrives two times. The call of the plugin ends only when the turn starts, so in a busy session a later refusal is not reported. Tested: a busy session finishes its answer first. Claude Code refuses a text that starts with `/`, so a message cannot run a slash command, and the command gives exit code 3.

### Read

Transcripts are in `~/.claude/projects/<folder>/<sessionId>.jsonl`. The documents say that the format is internal and can change in any release, and they recommend the Agent SDK. The SDK reader is not sufficient: `getSessionMessages` returns only the messages after the last context compaction. In a test session it gave 46 tool calls and the file had 545. The SDK also adds about 350 MB with its default install.

So crosstalk reads the file itself. A 25 MB file took 0.15 s. Rules for the parser:

- Use only `user` and `assistant` records and compaction marks. Ignore a record type that is not known.
- One message can be in more than one record. Count a tool call by its unique id.
- `origin.kind` shows who wrote a user turn: `human`, `peer` or `task-notification`.
- A message that arrives while Claude works is not a `user` record. It is an `attachment` of type `queued_command`.
- A tool failure is a `tool_result` with `is_error: true`.

## Antigravity

### Connection

The App writes `~/.gemini/antigravity/daemon/hub_<port>.json` with a process id, port and token. Old files stay after a restart. Use the newest file whose process is alive. If there is none, the App is closed: `read` by id still works, `send` gives exit code 4. Never print the token.

### List

`POST /product.v1.ConversationService/ListConversations` on the local port gives id, title, run state and time (tested). `GetConversation` with `conversationId` gives the state of one conversation. These methods are not documented, so a change in the App can break `list`. They are only in this one file of the program.

### Send

| Route | Result | Decision |
| --- | --- | --- |
| `language_server.exe agentapi send-message <id> <text>` | Documented for sidecars. Tested outside a sidecar with `ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` in the environment. Works for idle and busy conversations | **Use** |
| `SendUserCascadeMessage` on the local port | Not documented. The text arrives as words of the user. Tested: in a busy conversation it goes into the running answer, and the agent can drop its work | **Use for `--as user`** |
| `agentapi send-message --as-user` | Refused outside a sidecar, by design of the vendor | Do not use |
| `agy` (the Antigravity CLI): `-p --conversation`, or `agy acp` | Documented. It starts its own process with its own conversations. There is no documented way to attach to a conversation that is open in the App | Not applicable |

It is not necessary to wait until the conversation is idle: the App puts the message in its queue and gives it to the agent when the current answer ends. If two messages wait, the agent gets both in one turn and can answer only one of them. In the test it did.

Gemini CLI is not necessary: the Antigravity CLI has its own ACP server. ACP is for a client that owns the session, so it does not help here.

### Read

The hooks document gives the location: `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`. `transcript_full.jsonl` beside it has the long fields without cuts (tested, not documented). Each line has `step_index`, `source`, `type`, `status`, `created_at`, and, where applicable, `content`, `tool_calls`, `exit_code`, `error`, `model` and token counts. The file needs no token and works when the App is closed, so it is better than `GetCascadeTrajectorySteps`, which returns the full conversation each time.

Not all conversations have this file: in the test, 56 of 59 folders had it. For the others, `read` says that there is no transcript.

## Codex

The Codex App, the CLI and the IDE extension use the same program and the same folder, `~/.codex` (or `CODEX_HOME`). crosstalk needs the `codex` command on the path.

### List

The Codex process that has a thread open keeps `~/.codex/thread-writer-locks/<thread>.lock` locked. On Windows a read of a locked file fails with `EBUSY`, so crosstalk knows which threads are open in any Codex process, without a connection to it (tested with a thread that is open in the Codex App). Old lock files stay, but no process locks them. The lock is not documented; it is in the open source of Codex.

A short `codex app-server` run then gives title, folder and time with `thread/list` (documented). Its `status` field is only about the threads of that run, so the state comes from the transcript: `busy` when the last turn has a start and no end. A thread that waits for an approval also shows `busy`.

### Send

| Route | Result | Decision |
| --- | --- | --- |
| `codex queue --thread <id> --message <text>` | In the help of the CLI, not on the documentation pages. Tested: idle and busy threads, a thread that is open in the Codex App, quotes, line breaks, 19,895 characters. Each Codex process looks at the queue every 10 seconds and starts a turn when the thread is idle | **Use** |
| `turn/start` through an own `codex app-server` | Documented, but a thread has one writer, and that is the process that has it open (seen in the source, not tested) | Do not use |
| `thread/inject_items` | Documented. Starts no turn, and only for a thread that the same server has open | Not applicable |
| `codex exec resume <id>` | Documented. It also needs to be the one writer of the thread (assumed) | Do not use |

**Codex shows the message as a user message.** The queue has no field for another author, so only the header says that an agent wrote it. This is weaker than in Claude Code and Antigravity, where the application itself marks the message. No route was found that starts a turn and names another author. With `--as user` the same command sends the text without the header. The header has an effect: in a live test a Codex agent refused to run a command outside its sandbox, because another agent asked for it.

If the thread closes before the process takes the message, the message stays in the queue and starts a turn when somebody opens the thread again.

A Codex agent runs commands in a sandbox. `crosstalk send` must run outside it: Codex asks for approval, or a rule in `~/.codex/rules/default.rules` allows it (documented): `prefix_rule(pattern = ["crosstalk", "send"], decision = "allow")`.

### Read

Transcripts are in `~/.codex/sessions/<date>/rollout-<time>-<thread>.jsonl`. Codex compresses old ones to `.jsonl.zst`. The documents call the path unstable. The reader went through 222 real threads without an error. For the two long threads that were compared, it gave the same number of messages, commands, tool calls and file changes as `thread/read`. Rules for the parser:

- Use `item_completed` events. A `response_item` with the role `user` can also be text that Codex added, such as `AGENTS.md`.
- After an undo, the thread continues in a new file. Its first record gives the older file and the first record number that is not valid any more.
- Codex uses the same record numbers again after an undo, so the cursor is the time of the record, which only grows.
- Very old threads do not have these events. `codex migrate-rollouts` converts them.

## Provider seam

Each provider is one file that implements this interface. Commands know only the interface.

```ts
interface Provider {
  name: 'claude' | 'antigravity' | 'codex'
  self(env: NodeJS.ProcessEnv): string | undefined
  list(): Promise<Session[]>
  find(idStart: string): string[]
  read(id: string): AsyncGenerator<Entry>
  send(id: string, text: string, senderName: string): Promise<Delivery>
  sendAsUser(id: string, text: string): Promise<Delivery>
}
```

## Transcript reader for telemetry

Other projects can need the number of tool calls and failures from the same files. The reader is therefore a module with no link to the commands, and other projects can import it. It gives one form for all providers:

```ts
type Entry = {
  cursor: number
  time?: string
  kind: 'user' | 'peer' | 'assistant' | 'tool_call' | 'tool_result' | 'error' | 'system'
  text?: string
  tool?: { id?: string; name?: string; failed?: boolean; exitCode?: number }
  model?: string
}
```

The cursor is the line number in the file, and for Codex the time. An Antigravity step number is not sufficient, because the App uses the same numbers again after an undo.

Antigravity does not write a call id on a tool result, and the results of parallel calls are not always in call order (tested). So a result has a tool name only when its step made one call: 1,510 of 4,157 results in the test. The total number of calls and failures is correct in all cases. crosstalk contains no telemetry.

## Language and form

TypeScript on Node. The mod must be JavaScript or TypeScript, so one language is sufficient. Current Node runs TypeScript files directly, so there is no build step. Node is on each machine where this must run.

A CLI first, for these reasons. Both agents have a shell. The shell gives the identity of the sender with no configuration. A person and a script can use it too. An MCP server needs registration in two applications and puts its tool text in each session. If a shell becomes a problem (for example, a sandbox that blocks it), a `crosstalk mcp` command can use the same modules.

## Safety

- By default a message says in its header that another agent wrote it. In Codex the header is the only mark. With `--as user` there is no mark, and an agent can approve something in the name of the user. The user takes that risk with the setting.
- Loop limit: at most 20 messages in 10 minutes between two sessions, then exit code 3. Claude Code limits loops for each sender, but each crosstalk message comes from a new sender process, so that limit probably does not see a loop (assumed). The counter is a small file in `%LOCALAPPDATA%/crosstalk/`. It holds addresses and times, not text.
- A session cannot send to itself.
- Text above 20,000 characters is refused. The message goes through a Windows command line, which has a limit of about 32,000. The sender can write a file and send its path.
- The program runs `.exe` files directly, without a shell, so message text is never read as a command.
- The message text is visible in the process list for a short time. Do not send secrets.

## Risks

| Risk | Result | Answer |
| --- | --- | --- |
| A Claude Code update changes the transcript | `read` breaks or loses data | Small parser, sample files in the tests, clear error for an unknown form |
| An Antigravity update changes the local port methods or `agentapi` | `list` or `send` breaks | `npm run test:live` after an update; each error names the failed step |
| Antigravity asks for approval of each `crosstalk` command | The agent waits for the user | One allow rule, not necessary with the Turbo preset |
| A Codex update changes the lock, the queue or the transcript | `list`, `send` or `read` breaks | `npm run test:live:codex` after an update |
| Codex gives a message too much trust, because it looks like a user message | It obeys another agent as if it were the user | The header says who wrote the text |
| Gemini gives a system message too much trust | It obeys another agent as if it were the system | The header says who wrote the text |

## Not tested

- Delivery to a Claude session that a person has open in a terminal or in the Desktop app. The documents say that terminal sessions work the same way; all tests used background sessions.
- A message that the receiver holds for approval.
- An Antigravity conversation that waits for a permission, or that was not opened since the App started.
- An Antigravity agent whose terminal runs in the sandbox.
- `crosstalk send` inside the Codex sandbox.

## Sources

- Claude Code: [cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging), [mods API](https://code.claude.com/docs/en/plugins/mods/api), [sessions and transcripts](https://code.claude.com/docs/en/sessions), [channels](https://code.claude.com/docs/en/channels), [hooks](https://code.claude.com/docs/en/hooks)
- Antigravity: [sidecars and agentapi](https://antigravity.google/docs/sidecars), [hooks and transcript path](https://antigravity.google/docs/hooks), [headless mode](https://antigravity.google/docs/cli/headless/), [ACP](https://antigravity.google/docs/ide/extensions/acp/), [permissions](https://antigravity.google/docs/permissions)
- Codex: [app-server](https://developers.openai.com/codex/app-server), [rules](https://developers.openai.com/codex/rules), [skills](https://developers.openai.com/codex/skills), [source](https://github.com/openai/codex) (`ext/queue`, `rollout/src/writer_lock.rs`)
- [T3 Code](https://github.com/pingdotgg/t3code) (MIT): its Claude history reader calls the Agent SDK, so it has the same compaction limit. No code was copied.
