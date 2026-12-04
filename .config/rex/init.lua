-- Rex keyboard shortcut reference
-- Copied from Rex Beta 0.1.0 (1541), Settings > Shortcuts.
-- These comments document the shortcuts; Rex supplies the actual bindings.
-- Cmd = Command, Alt = Option. No tmux prefix is needed.
-- https://www.superlogical.com/rex/docs/customize/keyboard-shortcuts

-- Windows
-- Cmd+N                  New window
-- Cmd+Shift+W            Close window
-- Cmd+W                  Close focused pane, otherwise tab, otherwise window

-- Sessions (one project per session)
-- Cmd+Shift+N            New session
-- Cmd+K                  Change session / session picker
-- Cmd+R                  Refresh sessions
-- No shortcut assigned: next/previous session, rename session, close session.

-- Tabs (separate terminals within a session)
-- Cmd+T                  New tab
-- Cmd+Alt+W              Close entire tab
-- Cmd+Shift+]            Next tab
-- Ctrl+Tab               Next tab (alternative)
-- Cmd+Shift+[            Previous tab
-- Ctrl+Shift+Tab         Previous tab (alternative)
-- Cmd+1 through Cmd+8    Select tab by position (shown in Settings screenshot)
-- No shortcut assigned: rename tab.

-- Panes
-- Pane split/navigation shortcuts have not been verified yet.
-- The Pane section follows Tab in Settings > Shortcuts.

-- App
-- Cmd+Shift+P            Command palette
-- Cmd+,                  Settings
-- Cmd+Shift+,            Rex diagnostics
-- Cmd+Shift+U            Install update
-- Cmd+Shift+.            Dismiss notice

-- Add rex.bind / rex.unbind calls below only for deliberate customizations.

-- Vim-aware pane navigation (like vim-tmux-navigator).
-- Ctrl+h/j/k/l moves focus between Rex panes, except when the pane runs (n)vim:
-- then the key passes through and nvim's own keymaps hand off at its edges
-- (see nvim/lua/config/keymaps.lua).
local terminal = "com.superlogical.terminal"
local vim_names = { vim = true, nvim = true, vi = true, view = true }

local function runs_vim(block_id)
	local process = rex.block.call(terminal, "process", { block_id = block_id })
	local foreground = process and process.foreground
	if not foreground then return false end
	return vim_names[foreground.name] or vim_names[foreground.argv0] or false
end

for key, direction in pairs({ ["ctrl+h"] = "left", ["ctrl+j"] = "down", ["ctrl+k"] = "up", ["ctrl+l"] = "right" }) do
	rex.bind(key, function(ctx)
		if runs_vim(ctx.block_id) then return false end
		rex.session.focus_direction({ direction = direction })
		return true
	end)
end
