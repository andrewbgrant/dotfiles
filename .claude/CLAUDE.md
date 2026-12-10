# Code

- These are my defaults; where a repo has an established convention, match it.
- I read a feature top to bottom and step through it in a debugger, so keep its logic in one place: sequential statements with named intermediate values, no wrappers that only forward a call, and no single-caller helper unless it names a genuinely hard step.
- Build only for cases that exist: no speculative options, layers, generics or type variants.
- Keep a feature's data in one or two shapes that pass through its steps unchanged, rather than reshaping it into a new type at each function.
- Add to the file that owns the concern; a new file needs a new responsibility.
- Name things for what they hold or do, and spell names out; well-known abbreviations stay.
- In TypeScript, use `type` over `interface` and `function` declarations for named functions.
- Add permanent tests only for complex logic, and remove temporary ones before finishing.

# Processes

- Make routine decisions and act; ask only before destructive, production or hard-to-undo changes.
- Start dev servers and other long-running processes in a Rex tab (`rex window new Server --focus=false -c <dir> -- <cmd>`) so I can see and stop them, not as background jobs. Stop any you started before finishing unless I say to keep them.
- Browser automation runs in its own visible Chrome window, never mine, and must not take focus because I keep working while it runs: launch with `open -g -n -a 'Google Chrome' --args --remote-debugging-port=… --user-data-dir=…`, then drive it with `playwright-cli attach --cdp=http://127.0.0.1:<port>` (it launches nothing itself), and never call `bringToFront()`.
- Coordinate subagents yourself and come to me only for decisions I have to make. No report files unless I ask.

# Commits and pull requests

- Commit only when I ask; an earlier "commit this" doesn't cover later work.
- Branch names describe the change only, with no username or other prefix.
- No AI attribution in commits or PRs.
- One coherent outcome per commit, with regression tests beside their fix. Titles name the outcome.
- PR descriptions are plain prose about the business logic: what was happening, why, what the change does, and any tradeoffs left in place.
- When reviewing a PR before I merge it, fix gaps on the branch instead of listing follow-ups. Report only checks I have to run and gaps left on purpose.

# Memory

- A preference for every project goes in this file, and a project convention goes in that repo's AGENTS.md. Memory is only for decisions and context those files can't hold.
- No status logs of finished work. Date anything time-bound and delete it once it's done.
