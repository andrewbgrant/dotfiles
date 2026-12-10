---
name: simplify
description: Review code, from recent changes up to the whole codebase, and rewrite it to be leaner and easier to follow, removing thin wrappers, needless layers, shifting data shapes and vague names without changing behavior
disable-model-invocation: true
---

Typing `/skill:simplify` is my request to rewrite code so it does the same thing with less to read. An argument names what to simplify: a path, a commit, a PR, a branch, or `repo` for the whole repository (see the last section). With none, take this branch's changes against the default branch plus anything uncommitted; on the default branch with nothing changed, ask me what to simplify.

## What to look for

I read a feature top to bottom and step through it in a debugger. Anything that makes me jump between places, or keep more in my head than the problem needs, is the target.

- **Call chains of thin wrappers.** `runJob` calls `startJob`, which calls `fetchJobData`, which calls `queryJobInformation`, and each adds a line or nothing. Collapse the chain into one function that reads top to bottom, with named intermediate values where a step needs explaining. Keep a separate function when it has several callers or names a genuinely hard step.
- **Data that changes shape at every step.** Each function takes one type and returns a slightly different one: fields renamed, copied into a new object, partly picked, wrapped or unwrapped. Pick one or two shapes the feature's data keeps from start to finish and pass those through. Delete types that are the same data under another name, and mapping code that only renames or copies fields. Convert only at a real boundary, such as an API response or a database row.
- **Vague or misleading names.** `data`, `info`, `handle`, `process`, `manager`, `helper`, or names that describe the mechanism instead of the result. Rename things to say what they hold or do in this domain.
- **Splitting with no payoff.** Files, classes, modules or interfaces with one implementation and one caller, and layers that exist "for later". Fold them back into the code that uses them.
- **Code for cases that don't exist.** Options and parameters that every caller passes the same way, config with one value, generics with one type, branches for states that can't happen, error handling that only rethrows or relabels, and dead code. Remove them.
- **Length without content.** Comments that restate the code, repeated logic that a loop or one shared expression would cover, and ceremony the language doesn't require.

Don't overcorrect. Simpler is not just fewer lines: don't merge separate responsibilities into one giant function, don't replace clear names with short ones, and don't make code clever to save lines. Where the repo has an established convention, match it.

## How to work

1. Read whole features, not just the changed lines. Follow each entry point's calls to the end, and list the types its data passes through on the way.
2. Run the repo's tests and type checks before changing anything, so you know the starting state. If there are none, say how you'll confirm behavior is unchanged.
3. Rewrite. Behavior stays identical, including outputs, error messages and anything other code depends on. Change a public interface only if you also update every caller in the repo.
4. Run the checks again and fix anything you broke.

Don't commit. Finish with what you changed in each area and why, the line count before and after (`git diff --stat`), and anything that looks complex but earns it, with the reason you left it.

## Whole codebase

`/skill:simplify repo` is an occasional sweep of the whole repository, too large to hold in one context, so it works area by area.

1. Map the codebase: its features and modules, with their sizes and how they connect. Rank areas by how much simpler they would get, using the longest files and functions, the deepest call chains, the most types for the same data, and the most churn in `git log`. Skip generated, vendored and third-party code.
2. Create a branch named for the sweep, such as `simplify-codebase`, unless I'm already on one for it.
3. Work through the areas from the top of the ranking, each as the steps above describe. When `$REX_BLOCK` is set, give independent areas to subagents (subagents skill), one area each, telling each which files it owns and that it must not commit. Each needs a fresh context for its own area anyway.
4. Run the checks and commit each area separately, one commit per area with a title that names what got simpler, so I can review or revert any one of them. Typing `repo` is my request to commit on that branch; push nothing.
5. Stop when the remaining areas would only get marginally simpler. Finish with the commits in order, the line count before and after for each, and the areas you skipped and why.
