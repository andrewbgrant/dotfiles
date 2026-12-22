---
name: ship
description: Commit this checkout's work on a branch named for the change, open a pull request, then review it and fix what the review finds
disable-model-invocation: true
---

Typing `/skill:ship` is my request to commit, push and open a pull request for the work in this checkout. Never merge it.

1. Read the state: current and default branch, `git status`, the full diff including untracked files, unpushed commits, and any pull request the branch already has (`gh pr view`).
2. Decide what belongs in the change. Leave out scratch notes, unrelated churn, and anything I said to keep out, and stash those under a message that says what they are. If nothing is left to commit or push, say so and stop.
3. On the default branch, create a branch named for the change only: short, lowercase, hyphenated, no prefix. Otherwise keep the branch.
4. Commit one coherent outcome at a time, staging by hunk where a file mixes outcomes. A regression test goes in the same commit as its fix. Titles name the outcome in the repo's commit style.
5. Run the repo's checks and fix what they find in the commit it belongs to.
6. Push with `git push -u origin <branch>` and open the pull request with `gh pr create`, or update the existing one. Fill in the repo's PR template if it has one; otherwise the description is plain prose about the business logic: what was happening, why, what the change does, and any tradeoffs left in place.
7. Review the pull request's full diff against the default branch for correctness bugs, missed cases, broken repo conventions, needless complexity of the kinds the simplify skill lists, and tests that don't exercise the change. A review anchored on your own reasoning misses what you missed, so hand it to one subagent (the `subagent_start` tool) with just the PR number and these criteria, end your turn until its report arrives, and verify what it reports. Fix real problems on the branch in new commits, since the branch is pushed, rerun the checks and push. Don't list follow-ups you could fix now.
8. Wait for CI with `gh pr checks --watch`, setting the bash timeout to 1800 seconds because the default stops it after 300, then fix failures and push again.

Finish with the PR link, the commits, what the review fixed, anything stashed with the `git stash pop` that restores it, and only the checks I have to run or gaps left on purpose.
