# Contributing

Bug reports and pull requests are welcome. For a change that is larger than a small fix, open an issue first, so that the approach is agreed before you write it.

## Ground rules

- No runtime dependencies and no build step. Node runs the TypeScript files directly.
- Use a program or a file that the vendor ships. Do not write to a private pipe, a database or a transcript of an agent.
- A message has the header that says who wrote it, unless the user chose `--as user` or the `sendAs` setting. When an agent has no way to send as the user, give an error. Never change the mode silently.
- Each agent is one file in `src/` that implements `Provider` from `src/types.ts`. The commands know only that interface.
- Write in [docs/design.md](docs/design.md) what you found out about an agent program, and mark it as documented, tested or assumed.
- Use invented transcripts in the tests. Never commit a real one.

## Workflow

1. Run `npm run check` and `npm test`. CI runs both on Windows.
2. If you change a provider, also run its live test: `npm run test:live` (Claude Code and Antigravity) or `npm run test:live:codex` (Claude Code and Codex). They use a small part of your plans. CI cannot run them, so say in the pull request which ones you ran.
3. Give the pull request a [Conventional Commits](https://www.conventionalcommits.org/) title, such as `fix(codex): read a thread after an undo`. Pull requests are squash-merged under that title.
