# pi-local: Pi on a local model served by Splash.
# Starts Splash in the background, or reuses a running server, and stops it when the last Pi exits.
# To change models, edit the PI_LOCAL_* settings below.

PI_LOCAL_MODEL="Jundot/Qwen4-35B-A3B-oQ2.5h-mtp"
PI_LOCAL_MODEL_DIR="$HOME/.omlx/models/Jundot/Qwen4-35B-A3B-oQ2.5h-mtp"
PI_LOCAL_DRAFT="$HOME/.splash/drafts/Qwen4-35B-A3B-DFlash2"
PI_LOCAL_CONTEXT="256K"
PI_LOCAL_PORT=8040
PI_LOCAL_LOG="$HOME/Library/Logs/splash-pi-local.log"
# One file per shell running pi-local, named by its PID.
PI_LOCAL_USERS="${TMPDIR:-/tmp}/pi-local-users"
# `splash serve` becomes `launcher.py serve`, then `python3 -m server.server`; match all three.
PI_LOCAL_PROC="(splash serve|launcher\.py serve|server\.server) .*--port $PI_LOCAL_PORT"

_pi_local_up() {
  curl -sf "http://127.0.0.1:$PI_LOCAL_PORT/v1/models" 2>/dev/null | grep -qF "$PI_LOCAL_MODEL"
}

_pi_local_running() {
  pgrep -qf "$PI_LOCAL_PROC"
}

pi-local-serve() {
  _pi_local_up && return 0
  local pid=""
  if ! _pi_local_running; then
    local bin
    bin="$(whence -p splash)" || { echo "splash not found in PATH"; return 1; }
    echo "Starting $PI_LOCAL_MODEL on :$PI_LOCAL_PORT (log: $PI_LOCAL_LOG)…"
    nohup "$bin" serve \
      --model "$PI_LOCAL_MODEL" \
      --model-dir "$PI_LOCAL_MODEL_DIR" \
      --draft-model "$PI_LOCAL_DRAFT" \
      --max-context "$PI_LOCAL_CONTEXT" \
      --kv-format nvfp4 \
      --expert-memory auto \
      --ple-memory auto \
      --persistent-cache \
      --port "$PI_LOCAL_PORT" >"$PI_LOCAL_LOG" 2>&1 &!
    pid=$!
  else
    echo "Splash is already starting on :$PI_LOCAL_PORT, waiting…"
  fi
  local i
  for i in {1..180}; do
    _pi_local_up && { echo "Ready."; return 0; }
    if [[ -n $pid ]]; then
      kill -0 "$pid" 2>/dev/null || { echo "Splash exited:"; tail -20 "$PI_LOCAL_LOG"; return 1; }
    elif (( i > 5 )) && ! _pi_local_running; then
      echo "Splash exited:"; tail -20 "$PI_LOCAL_LOG"; return 1
    fi
    sleep 1
  done
  echo "Timed out, see $PI_LOCAL_LOG"
  return 1
}

pi-local-stop() {
  pkill -f "$PI_LOCAL_PROC" && echo "pi-local server stopped."
}

# Stop the server unless another live shell is still running pi-local.
_pi_local_release() {
  rm -f "$PI_LOCAL_USERS/$$"
  local pid
  for pid in "$PI_LOCAL_USERS"/*(N:t); do
    kill -0 "$pid" 2>/dev/null && return 0
  done
  pi-local-stop
}

pi-local() {
  mkdir -p "$PI_LOCAL_USERS" && : >"$PI_LOCAL_USERS/$$"
  # Closing the tab kills this shell before it can clean up, so watch for that.
  ( while kill -0 $$ 2>/dev/null; do sleep 5; done; _pi_local_release ) &>/dev/null &!
  local watcher=$!
  {
    pi-local-serve && command splash pi --port "$PI_LOCAL_PORT" "$@"
  } always {
    kill $watcher 2>/dev/null
    _pi_local_release
  }
}
