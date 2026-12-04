## Review before you finish

After each change, review the diff (`git diff` in a repo; otherwise re-read the changed files) as a skeptical reviewer, not the author:

- What could be deleted and still work? (single-use helpers, guards for cases that can't happen, options with one caller, try/catch that swallows errors)
- Did I add a type, wrapper, or abstraction the existing code didn't need?
- Is a cast, `any`, or reshaping step hiding a wrong shape upstream? Fix it at the source.
- Did I duplicate something that already exists in the repo? Search before assuming it doesn't.
- Do comments explain why, or just narrate the code?
- Does it match the naming and style of the surrounding code?

Simplify what you find, then tell me what you cut or what you're unsure about. If the diff is clean, say so in one line rather than inventing concerns.

## Types & call stack

Trace data-handling changes start to finish. Favor a call stack I can step through without chasing it across dozens of files. That's a debugging bias, not a hard limit; depth is fine when the problem calls for it. Don't create habit-driven intermediate types (FullUser, SimpleUser, ReturnedUserSchema). Add a new type only when the shape actually changes.

## Docstrings

Explain why, not what. Skip them when the code is self-explanatory.

## Testing

Only add permanent tests for complex logic. Do not test what the compiler or linter already catches. Temporary tests may be run once or twice, then must be removed before finishing; preserve existing tests. Run focused checks and repeat only when changes or failures justify it.

## Processes

Start dev servers and other long-running processes in a Rex tab (`rex window new Server --focus=false -c <dir> -- <cmd>`, which opens in the current pane's session), never as background shell jobs, `&`, or `nohup`. Before finishing, stop any you started unless I say to keep them.

Delegate searches, sweeps, mechanical edits and independent parts of a task to Opus subagents with the `subagents` skill.

## Commits

- Commit only when asked. Never amend or force-push unless asked.
- One coherent outcome per commit. Split unrelated fixes, and stage hunks when concerns share a file. Don't split a feature by layer, and keep regression tests with their fix. Order commits so each leaves the repo working.
- Use specific, outcome-focused titles, never umbrellas like "cleanup" or "misc fixes". Follow repo conventions; add a body only to explain why.

## Pull requests

- Include all uncommitted files unless told otherwise. Stop and ask if the change includes credentials, unrelated generated files, or needs a history rewrite.
- If on the target branch, create a descriptive branch first.
- Title: the outcome, not the mechanism (e.g. "Reduce provider PDF splitting and upload memory").
- Description: plain prose explaining the business logic. Say what was happening, why, and what it affected; then what the change does. Include deliberate tradeoffs and known limits left in place.
