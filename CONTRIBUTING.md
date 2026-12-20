# Contributing

For more than a small fix, open an issue first.

## Rules

- No runtime dependencies and no build step.
- Use only programs and files that the vendor ships. Do not write to a private pipe, a database or a transcript of an agent.
- Never change between agent mode and user mode silently. If an agent cannot receive a message as the user, give an error.
- Each agent is one file in `src/` that implements `Provider` from `src/types.ts`. The commands know only that interface.
- Record what you find out about an agent in [docs/design.md](docs/design.md), marked as documented, tested or assumed.
- Use invented transcripts in tests. Never commit a real one.

## Pull requests

1. Run `npm install`, `npm run check` and `npm test`.
2. If you change a provider, run its live test and say so in the pull request, because CI cannot run it. Live tests use a small part of your plans.
   - Claude Code and Antigravity: `npm run test:live`
   - Claude Code and Codex: `npm run test:live:codex`
   - Antigravity CLI: `npm run test:live:agy`. It opens minimized windows and uses a separate home folder.
3. Use a [Conventional Commits](https://www.conventionalcommits.org/) title, such as `fix(codex): read a thread after an undo`.
