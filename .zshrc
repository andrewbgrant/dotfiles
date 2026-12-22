# Ghostty only auto-injects integration into its initial shell, not tmux shells.
if [[ -n $GHOSTTY_RESOURCES_DIR ]]; then
  source "$GHOSTTY_RESOURCES_DIR"/shell-integration/zsh/ghostty-integration
fi

bindkey -e

# Autocomplete
zstyle ':autocomplete:*' min-input 3
zstyle ':autocomplete:*' delay 0.2
source /opt/homebrew/opt/zsh-autocomplete/share/zsh-autocomplete/zsh-autocomplete.plugin.zsh
source /opt/homebrew/share/zsh-autosuggestions/zsh-autosuggestions.zsh

# History
HISTFILE="$HOME/.local/state/zsh/history"  # /etc/zshrc defaults it to ~/.zsh_history
HISTSIZE=5000
SAVEHIST=5000
setopt HIST_IGNORE_DUPS      # Don't record duplicates
setopt HIST_IGNORE_SPACE     # Don't record commands starting with space
setopt SHARE_HISTORY         # Share history between sessions
setopt HIST_VERIFY           # Show command before executing from history

# Language & Toolchain Paths
# Add node to PATH directly (fast, no nvm load; zsh-native, no subprocesses)
export NVM_DIR="$HOME/.nvm"
if [[ -d "$NVM_DIR/versions/node" ]]; then
  if [[ -r "$NVM_DIR/alias/default" && -n "$(<$NVM_DIR/alias/default)" ]]; then
    node_matches=("$NVM_DIR/versions/node"/v$(<$NVM_DIR/alias/default)*(N))
  else
    node_matches=("$NVM_DIR/versions/node"/v*(om[1]))  # most recently installed
  fi
  [[ -n ${node_matches[-1]} ]] && export PATH="${node_matches[-1]}/bin:$PATH"
fi

# Lazy load nvm (only when explicitly needed)
nvm() {
  unset -f nvm
  [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
  [ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"
  nvm "$@"
}

# bun 
export PATH="$HOME/.bun/bin:$PATH"
# _bun runs a bare compinit (writing ~/.zcompdump) unless compinit exists;
# zsh-autocomplete already initialized completion, so stub it while sourcing.
if [ -s "$HOME/.bun/_bun" ]; then
  compinit() { : }
  source "$HOME/.bun/_bun"
  unfunction compinit
fi

# Python/uv
[[ -r "$HOME/.local/bin/env" ]] && . "$HOME/.local/bin/env"
# Lazy load uv (the completion eval is only needed once uv is used)
uv() {
  unfunction uv
  eval "$(uv generate-shell-completion zsh)"
  uv "$@"
}
# Default Python env for scratch work and VS Code notebooks
if [ -d "$HOME/.local/share/venv" ]; then
    source "$HOME/.local/share/venv/bin/activate"
fi

#####################################################################
# Prompt and Appearance

# Colors
PURPLE='%F{5}'
BLUE='%F{cyan}'
GREEN='%F{green}'
RED='%F{red}'
RESET='%f'

# Git Prompt: branch + staged/unstaged dirty state; untracked files are ignored.
git_prompt_info() {
	local git_cmd=${commands[git]:-git} branch dirty
	# Bypass Apple's launcher without overriding other Git installations on PATH.
	if [[ $git_cmd == /usr/bin/git && -x /Library/Developer/CommandLineTools/usr/bin/git ]]; then
		git_cmd=/Library/Developer/CommandLineTools/usr/bin/git
	fi
	branch=$("$git_cmd" symbolic-ref --short -q HEAD 2>/dev/null) \
		|| branch=$("$git_cmd" rev-parse --short=7 HEAD 2>/dev/null) \
		|| return 0
	if "$git_cmd" diff --quiet HEAD 2>/dev/null; then
		dirty="${GREEN}✔"
	else
		dirty="${RED}✗"
	fi
	echo "${PURPLE}(${branch} ${dirty}${PURPLE})${RESET}"
}
setopt PROMPT_SUBST
PROMPT="${BLUE}%3~ \$(git_prompt_info)${RESET}
% "

#####################################################################
# Aliases

# Homebrew belongs to the personal account; other accounts on this Mac install through it.
[[ -O /opt/homebrew ]] || alias brew='sudo -Hu andrewgrant brew'
alias tailscale="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
alias vim='nvim'
alias cls="printf '\033[2J\033[3J\033[H'"
alias l='eza'
alias ls='eza -lha --group-directories-first --icons'
alias lg='lazygit'
alias venv='source venv/bin/activate 2>/dev/null || source .venv/bin/activate'

alias gl="git log --oneline"

# Directory navigation
alias ..='cd ..'
alias ...='cd ../..'
alias ....='cd ../../..'

c() {
  clang "$1" -o /tmp/c-run && /tmp/c-run
}

# oMLX: CLI shim path begin
case ":$PATH:" in
  *":$HOME/.omlx/bin:"*) ;;
  *) export PATH="$HOME/.omlx/bin:$PATH" ;;
esac
# oMLX: CLI shim path end

# Rex uses these shell titles when "Prefer generated titles" is off.
if [[ -n $REX_BLOCK ]]; then
  # Show the command and directory, shortening long paths to ../folder.
  # Shell hooks let manually renamed Rex tabs keep their chosen names.

  autoload -Uz add-zsh-hook

  # Preserve paths up to 24 characters; longer paths keep the final folder name.
  print_rex_terminal_title() {
    local directory_label=$PWD
    if [[ $PWD == $HOME ]]; then
      directory_label='~'
    elif [[ $PWD == $HOME/* ]]; then
      directory_label="~/${PWD#$HOME/}"
    fi

    if (( ${#directory_label} > 24 )); then
      directory_label="../${PWD:t}"
    fi

    # Directory names may contain control characters; omit them from terminal titles.
    directory_label=${directory_label//[[:cntrl:]]/}
    printf '\033]2;%s %s\007' "$1" "$directory_label"
  }

  # Restore the shell name whenever a command finishes and the prompt returns.
  print_rex_shell_title() {
    print_rex_terminal_title zsh
  }

  # Use zsh's expanded command text so aliases such as lg display as lazygit.
  # Only print a simple executable name; never include command arguments.
  print_rex_command_title() {
    local -a command_words
    command_words=( ${(z)2} )
    local program_name=${command_words[1]:t}

    if [[ -z $program_name || $program_name == *[^a-zA-Z0-9_.+-]* ]]; then
      program_name=zsh
    fi

    print_rex_terminal_title "$program_name"
  }

  add-zsh-hook precmd print_rex_shell_title
  add-zsh-hook preexec print_rex_command_title
fi

# Keep the CLI matching the Rex server ahead of other installed versions.
if [[ -n $REX_BIN_DIR ]]; then
  path=("$REX_BIN_DIR" "${(@)path:#$REX_BIN_DIR}")
fi


source ~/dotfiles/.config/zsh/pi-local.zsh
