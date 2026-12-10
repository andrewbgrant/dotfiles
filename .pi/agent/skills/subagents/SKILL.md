---
name: subagents
description: Spawn subagents (other pi agents in Rex tabs) and exchange messages with them. Use when the user asks for subagents, delegation or parallel work ("use subagents to work on this"). On your own, only when part of the work needs a context of its own, such as a long independent task or a review that shouldn't be anchored on your read, since a subagent repeats lookups you've already done and costs several times as much. Requires Rex ($REX_BLOCK set).
---

# Subagents

A subagent is an ordinary interactive `pi` in its own Rex tab. The user can watch it and type to it. Agents talk by typing one-line messages into each other's panes, so a message arrives as a normal user message and wakes an idle agent.

Do the work yourself when it is a handful of tool calls. A subagent knows only what you put in its brief, including the rules it must work within, such as files or sources it may not use.

## Spawn

Pick a short unique tab name (`scout`, `tests`, `review-auth`). Run from the project directory:

```sh
rex window new scout --focus=false -c "$PWD" -- env PI_SUBAGENT=1 pi \
  --model claude-code/claude-opus-5-5 \
  --append-system-prompt ~/.pi/agent/skills/subagents/subagent.md \
  "You are subagent 'scout'. Orchestrator pane: $REX_BLOCK. Other agents: tests, review-auth.
Task: <goal, what is already known or ruled out, files worth reading, what to report back>"
```

Spawn independent subagents together so they run in parallel. Tell agents that touch the same files who owns what.

## Talk

```sh
rex send -w scout "[from orchestrator] also check the migrations folder" && rex send-key -w scout enter
```

Messages are one line: a newline submits early. Put anything long in a file and send its path.

## Wait

After spawning, end your turn. Each subagent's report arrives as a `[from <name>]` message. Don't poll or sleep. If one seems stuck, look: `rex capture -w scout --trim | tail -40`.

Reports are claims, not facts: verify what matters before relying on it.

## Finish

Close each tab once you have what you need: `rex window close scout`. Leave it open if the user is still using it.
