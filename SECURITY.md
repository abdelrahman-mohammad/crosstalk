# Security policy

crosstalk lets one AI agent put text into the session of another one. These are security issues:

- A way to send a message that does not have the crosstalk header, or that names a wrong sender.
- Message text that a shell or an agent program reads as a command or as an option.
- A local token of the Antigravity App that is printed, logged, stored or sent to another place than the App itself.
- A way around the loop limit.

These are known limits, not defects:

- Every program that runs as your user can already read the transcripts and can call the same agent programs. crosstalk does not protect one program of a user from another one.
- The header tells the receiver that another agent wrote the text. It cannot force the receiver to be careful. A message can contain a prompt injection, so treat the permissions of each agent as the true limit.
- The message text is visible in the process list for a short time. Do not send secrets.

## Reporting a vulnerability

Report it privately through [GitHub's private vulnerability reporting](https://github.com/abdelrahman-mohammad/crosstalk/security/advisories/new), not in a public issue.

## Supported versions

Only the latest commit on `main` is supported.
