# Security policy

Report a vulnerability [privately on GitHub](https://github.com/abdelrahman-mohammad/crosstalk/security/advisories/new), not in a public issue. Only the latest commit on `main` is supported.

## Security issues

- A message without the header that nobody asked for with `--as user` or `sendAs`, or a header with a wrong sender.
- Message text that a shell or an agent program reads as a command or an option.
- An Antigravity token that is printed, logged, stored or sent anywhere except to the App or CLI that it belongs to.
- A way around the loop limit.

## Known limits

- The header cannot force the receiver to be careful, and a message can contain a prompt injection. The permissions of each agent are the true limit.
- The header tells the receiver to answer without asking its user, so it can give information to another agent that the user did not want to share. With the allow rules from the README, no approval shows the answer first. `--file` can read each file that the user can read, also when the rules of the agent refuse that file.
- An agent writes its answer into a shell command. If it copies `$NAME`, `%NAME%`, `$(...)`, a quote or a backtick from a message, its shell can put in a value, add an option such as `--as user`, or run a command. The skill tells it to use `--file` for such text, but an agent without the skill sees only the header.
- With `--as user` or `sendAs`, an agent speaks as the user of the other session. The Claude Code plugin submits every text that a program writes into its inbox folder.
- The sender in the header comes from environment variables. An agent that changes or removes them can name another session, and an agent that another agent started can have the variables of both and name either one. A program without these variables can name any running session with `--from`. The loop limit counts the sender that the header names.
- crosstalk does not protect programs of the same user from each other. They can already read the transcripts and call the agent programs.
- The message text is visible in the process list for a short time.
