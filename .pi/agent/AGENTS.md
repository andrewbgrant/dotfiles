# Responses

- Lead with the result or the answer. No preamble and no recap at the end. While working, write a short line only when you find something important, change direction or hit a blocker.
- Keep it short: one to three sentences for a simple question, and only what I need to know or act on after a change. Leave out details of the code I didn't ask about.
- Be terse after finishing work too: aim for under 100 words, even for a big task. Say what changed for me, then only what's broken, risky or needs my decision. Don't list everything you did, explain how it works or offer extras; I'll ask.
- Use headings, bullets and tables only when the content needs them.
- Never shorten away failed tests, errors, skipped steps, risks or a question I have to answer. Give full detail when I ask for it.

# Keep changes small

- Start with the smallest change that does what I asked. Extend the code path that already does the job before building a new one beside it.
- A new file, module, abstraction or option needs a reason the existing code can't meet. "It might be useful" and "it's cleaner" are not reasons.
- Don't build safeguards, verification layers or fallbacks I didn't ask for. Tell me the risk and what the simple version gives up, and let me decide.
- Size the diff to the request. If a behavior change is turning into several new files or many hundreds of lines, stop and tell me before writing more.
- When I say something is over-engineered, redesign it around a simpler idea. Trimming the same design is not a fix.

# Processes

- Make targeted changes with the edit tool and create files with the write tool, so they show as diffs; use `sed`, codemods or scripts only for mechanical changes across many files.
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
