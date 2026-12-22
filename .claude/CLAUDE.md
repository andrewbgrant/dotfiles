# Keep changes small

- Start with the smallest change that does what I asked. Extend the code path that already does the job before building a new one beside it.
- A new file, module, abstraction or option needs a reason the existing code can't meet. "It might be useful" and "it's cleaner" are not reasons.
- Don't build safeguards, verification layers or fallbacks I didn't ask for. Tell me the risk and what the simple version gives up, and let me decide.
- Size the diff to the request. If a behavior change is turning into several new files or many hundreds of lines, stop and tell me before writing more.
- When I say something is over-engineered, redesign it around a simpler idea. Trimming the same design is not a fix.

# Processes

- Start dev servers and other long-running processes in a Rex tab (`rex window new Server --focus=false -c <dir> -- <cmd>`) so I can see and stop them, not as background jobs. Stop any you started before finishing unless I say to keep them.
- For browser work, follow the `playwright-cli` skill: a separate visible Chrome when we work together, headless when you test alone, never my own Chrome, and never take focus.
- Use `ast-grep` when a match depends on code structure, and for mechanical rewrites across many files; preview before applying with `-U`.

# Commits and pull requests

- Commit only when I ask; an earlier "commit this" doesn't cover later work.
- Branch names describe the change only, with no username or other prefix.
- No AI attribution in commits or PRs.
- One coherent outcome per commit, with regression tests beside their fix. Titles name the outcome.
- PR descriptions are plain prose about the business logic: what was happening, why, what the change does, and any tradeoffs left in place.
- When reviewing a PR before I merge it, fix gaps on the branch and commit them instead of listing follow-ups; the review request covers those commits, but ask before pushing. Report only checks I have to run and gaps left on purpose.

# Memory

- A preference for every project goes in this file, and a project convention goes in that repo's AGENTS.md. Memory is only for decisions and context those files can't hold.
- No status logs of finished work. Date anything time-bound and delete it once it's done.
