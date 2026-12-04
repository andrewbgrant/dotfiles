# Code

- Readable beats clever. I should be able to read a feature top to bottom and step through it in a debugger without hopping across files.
- No pass-through wrappers: a function must do real work, not rename or forward another call. Inline anything with one caller unless it names a genuinely hard step.
- No nested pipelines like `runQueue(buildCache(replaceCacheRows(fetchCandidates())))`. Write sequential statements with named intermediate values in one function.
- Don't create a file for one or two functions. Add to the existing file that owns the concern; a new file needs a new responsibility. Shared folders (`lib/`, `utils/`) are only for code with callers in two or more modules; extract when the second caller appears, not in advance.
- No speculative abstraction: no options, layers, generics or config for cases that don't exist yet. Fix what users commonly hit; mention a rare edge case in one line at most instead of building for it.
- Add a new type only when the shape actually changes; no habit-driven variants (FullUser, SimpleUser). Use `type`, not `interface`. Don't declare a type that only restates an object literal.
- Named functions are `function name()` declarations; arrows only for callbacks and inline lambdas.
- Spell names out so a new reader needs no decoding. Well-known abbreviations stay (DOB, MRN, QA, id, url, db). Never rename external contracts (JSON fields, DB columns) just for naming.
- Add permanent tests only for complex logic, not for what the compiler or linter catches. Remove temporary tests before finishing; keep existing ones.

# Processes

- Make routine decisions and act; ask only before destructive, production or hard-to-undo changes.
- Start dev servers and other long-running processes in a Rex tab (`rex window new Server --focus=false -c <dir> -- <cmd>`, which opens in the current pane's session), never as background Bash, `&`, or `nohup`. Before finishing, stop any you started unless I say to keep them.
- Use Opus subagents (`model: "opus"`) for all work, including searches, sweeps and mechanical edits.

# Commits and pull requests

- Commit only when I ask. Leave changes uncommitted for me to review; an earlier "commit this" doesn't cover later work.
- No AI attribution in commits or PRs: no "Generated with Claude Code" line, no Co-Authored-By trailer.
- One coherent outcome per commit; keep regression tests with their fix; order commits so each leaves the repo working. Titles name the outcome, never "cleanup" or "misc fixes".
- PR descriptions are plain prose about the business logic: what was happening, why, what it affected, what the change does, and any tradeoffs or limits left in place.
- When reviewing a PR before I merge it, fix any gap worth fixing on the branch instead of listing it as a follow-up. Report only checks I have to run and gaps left in place on purpose.

# Memory

- Before saving a memory, check this file, the project's AGENTS.md/CLAUDE.md and the existing memories; update or skip instead of duplicating.
- A preference that applies in every project doesn't go in memory: add it to this file and tell me.
- A project convention goes in that repo's AGENTS.md or docs, not memory. Memory is for decisions and context the files can't hold.
- Don't save status logs of finished work. Date anything time-bound and delete it once it's done or wrong.
