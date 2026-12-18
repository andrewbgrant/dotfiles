---
name: prep
description: Put uncommitted work on a branch named for the change, as one commit per outcome, ready for /ship
disable-model-invocation: true
---

Get this checkout ready for `/ship`. Left alone, `/ship` puts everything uncommitted into one commit on a branch it names `<username>/...`; it does neither when the work is already committed on a branch of its own. Typing `/prep` is my request to commit. Push nothing and open no pull request.

1. Read the state: current branch, default branch, `git status`, the full diff including untracked files, and any unpushed commits.
2. Decide what belongs in the change. Leave out scratch notes, unrelated edits such as line-ending churn, and anything I said earlier in this conversation to keep out. If nothing is left to commit, say so and stop.
3. Get onto the right branch. On the default branch, create one named for the change only: short, lowercase, hyphenated, no username and no other prefix. On an unpushed branch whose name carries a prefix, rename it. Otherwise keep the branch.
4. Commit one coherent outcome at a time, staging by hunk where a file mixes outcomes. A regression test goes in the same commit as its fix. Order the commits so each one builds on the last. Titles name the outcome in the repo's existing commit style; a body, if any, is plain prose, not a pull request description.
5. Run the repo's checks on the final tree and fix what they find in the commit it belongs to.
6. Stash whatever was left out, untracked files included, under a message that says what it is, because `/ship` commits anything still in the working tree. The working tree must end clean.

Finish with the branch name, the commits in order, what was stashed and the `git stash pop` that restores it, and tell me to type `/ship`.
