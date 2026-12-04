#!/bin/sh
# Claude Code status line: folder, git branch and state, model.
input=$(cat)
dir=$(printf '%s' "$input" | jq -r '.workspace.current_dir // .cwd')
model=$(printf '%s' "$input" | jq -r '.model.display_name')

out="\033[34m${dir##*/}\033[0m"

if status=$(git -C "$dir" --no-optional-locks status --porcelain=v2 --branch 2>/dev/null); then
  branch=$(printf '%s\n' "$status" | awk '/^# branch.head/ {print $3}')
  [ "$branch" = "(detached)" ] && branch=$(printf '%s\n' "$status" | awk '/^# branch.oid/ {print substr($3, 1, 7)}')
  ab=$(printf '%s\n' "$status" | awk '/^# branch.ab/ {a=substr($3,2); b=substr($4,2); s=""; if (a>0) s=s "↑" a; if (b>0) s=s "↓" b; print s}')
  staged=$(printf '%s\n' "$status" | awk '/^[12] / && substr($2,1,1) != "." {n++} END {print n+0}')
  modified=$(printf '%s\n' "$status" | awk '/^[12] / && substr($2,2,1) != "." {n++} END {print n+0}')
  untracked=$(printf '%s\n' "$status" | grep -c '^?')
  conflicts=$(printf '%s\n' "$status" | grep -c '^u ')

  state=""
  [ "$staged" -gt 0 ] && state="$state \033[32m+$staged\033[0m"
  [ "$modified" -gt 0 ] && state="$state \033[33m~$modified\033[0m"
  [ "$untracked" -gt 0 ] && state="$state \033[90m?$untracked\033[0m"
  [ "$conflicts" -gt 0 ] && state="$state \033[31m!$conflicts\033[0m"
  [ -z "$state" ] && state=" \033[32m✓\033[0m"
  [ -n "$ab" ] && ab=" \033[36m$ab\033[0m"

  out="$out  \033[35m $branch\033[0m$ab$state"
fi

printf '%b  \033[90m%s\033[0m' "$out" "$model"
