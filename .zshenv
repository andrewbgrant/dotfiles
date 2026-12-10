# Rex's server is a launchd agent, and launchd turns off on-demand downloads of
# online-only (dataless) files for its jobs, so OneDrive reads fail in Rex with
# "Resource deadlock avoided". The setting is inherited and zsh cannot change it,
# so restart this shell once through Python with downloads on (Ghostty's default).
if [[ -n $REX_BLOCK && -o login && $_DATALESS_ON_PID != $$ ]] &&
  [[ -x /Library/Developer/CommandLineTools/usr/bin/python3 ]]; then
  export _DATALESS_ON_PID=$$
  _dataless_args=()
  [[ -o interactive && ! -o monitor ]] && _dataless_args+=(+m)
  [[ -o interactive ]] && _dataless_args+=(-i)
  if (( ${+ZSH_EXECUTION_STRING} )); then
    _dataless_args+=(-lc "$ZSH_EXECUTION_STRING" "$ZSH_ARGZERO" "$@")
  fi
  exec /Library/Developer/CommandLineTools/usr/bin/python3 -I -c '
import ctypes, os, sys
ctypes.CDLL(None).setiopolicy_np(3, 0, 2)  # materialize dataless files, process scope, on
os.execv("/bin/zsh", ["-zsh", *sys.argv[1:]])' "${_dataless_args[@]}"
fi

# ~/.zshenv
# Only put essential environment variables here (needed for all shells)
[[ -r "$HOME/.cargo/env" ]] && . "$HOME/.cargo/env"

export VISUAL='nvim'
export EDITOR='nvim'

# Keep tool state out of $HOME
export SHELL_SESSIONS_DISABLE=1                            # Terminal.app's ~/.zsh_sessions
export PYTHON_HISTORY="$HOME/.local/state/python/history"  # ~/.python_history
export IPYTHONDIR="$HOME/.local/state/ipython"             # ~/.ipython (ipykernel state)
export MPLCONFIGDIR="$HOME/.cache/matplotlib"              # ~/.matplotlib font cache
