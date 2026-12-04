-- copy current buffer path to clipboard
vim.keymap.set("n", "<leader>pp", function()
	local path
	if vim.bo.filetype == "oil" then
		local ok, oil = pcall(require, "oil")
		path = ok and oil.get_current_dir() or nil
	end
	path = path or vim.fn.expand("%:.")

	vim.fn.setreg("+", path)
	vim.notify("Copied path: " .. path, vim.log.levels.INFO)
end, { desc = "Copy file path to clipboard" })

-- Stage the saved contents of the current file, including untracked files.
local function stage_current_file()
	local path = vim.api.nvim_buf_get_name(0)
	if path == "" then
		vim.notify("Cannot stage an unnamed buffer", vim.log.levels.WARN)
		return
	end

	local directory = vim.fn.fnamemodify(path, ":h")
	vim.system({ "git", "-C", directory, "add", "--", path }, { text = true }, function(result)
		vim.schedule(function()
			if result.code == 0 then
				vim.notify("Staged " .. vim.fn.fnamemodify(path, ":."), vim.log.levels.INFO)
				local ok, gitsigns = pcall(require, "gitsigns")
				if ok then
					gitsigns.refresh()
				end
			else
				vim.notify(vim.trim(result.stderr or "git add failed"), vim.log.levels.ERROR)
			end
		end)
	end)
end

vim.keymap.set("n", "<leader>gS", stage_current_file, { desc = "Stage File" })
-- Windows
-- Move between windows; at the edge of nvim, hand off to the neighbouring tmux or Rex pane.
-- Both pass Ctrl+hjkl through to nvim (tmux.conf, rex/init.lua), so nvim decides when to leave.
local function navigate(wincmd, tmux_flag, rex_direction)
	return function()
		local before = vim.fn.winnr()
		vim.cmd("wincmd " .. wincmd)
		if vim.fn.winnr() ~= before then
			return
		end
		local block = vim.env.REX_BLOCK
		if vim.env.TMUX then
			vim.system({ "tmux", "select-pane", tmux_flag })
		elseif block and block ~= "" then
			vim.system({
				"rex",
				"api",
				"call",
				"-s",
				block,
				"session.focus_direction",
				vim.json.encode({ direction = rex_direction }),
			})
		end
	end
end
local nav_left = navigate("h", "-L", "left")
local nav_down = navigate("j", "-D", "down")
local nav_up = navigate("k", "-U", "up")
local nav_right = navigate("l", "-R", "right")

vim.keymap.set("n", "<C-h>", nav_left, { desc = "Go to left window or Rex pane" })
vim.keymap.set("n", "<C-j>", nav_down, { desc = "Go to lower window or Rex pane" })
vim.keymap.set("n", "<C-k>", nav_up, { desc = "Go to upper window or Rex pane" })
vim.keymap.set("n", "<C-l>", nav_right, { desc = "Go to right window or Rex pane" })
vim.keymap.set("n", "<leader>wx", "<C-W>c", { desc = "Delete window" })
vim.keymap.set("n", "<leader>w-", "<C-W>s", { desc = "Split window below" })
vim.keymap.set("n", "<leader>w|", "<C-W>v", { desc = "Split window right" })

-- Clear search with <esc>
vim.keymap.set({ "i", "n" }, "<esc>", "<cmd>noh<cr><esc>", { desc = "Escape and clear hlsearch" })

-- Remember the toggle so attaching another LSP does not re-enable hints.
vim.keymap.set("n", "<leader>ph", function()
	local enabled = not vim.lsp.inlay_hint.is_enabled({ bufnr = 0 })
	vim.g.disable_inlay_hints = not enabled
	vim.lsp.inlay_hint.enable(enabled, { bufnr = 0 })
end, { desc = "Toggle Inlay Hints" })

-- better indenting
vim.keymap.set("x", "<", "<gv")
vim.keymap.set("x", ">", ">gv")

-- lazy
vim.keymap.set("n", "<leader>pl", "<cmd>Lazy<cr>", { desc = "Lazy" })

vim.keymap.set("n", "<leader>pD", function()
	-- Get diagnostics for the current line
	local diagnostics = vim.diagnostic.get(0, { lnum = vim.fn.line(".") - 1 })

	-- If there are no diagnostics, notify the user
	if #diagnostics == 0 then
		vim.notify("No diagnostics on this line", vim.log.levels.INFO)
		return
	end

	-- Concatenate all diagnostic messages for the line
	local messages = {}
	for _, diagnostic in ipairs(diagnostics) do
		table.insert(messages, diagnostic.message)
	end
	local message_text = table.concat(messages, "\n")

	-- Copy the message(s) to the clipboard
	vim.fn.setreg("+", message_text)
	vim.notify("Copied diagnostics to clipboard:\n" .. message_text, vim.log.levels.INFO)
end, { desc = "Copy Line Diagnostics" })

-- diagnostic
vim.keymap.set("n", "<leader>pd", vim.diagnostic.open_float, { desc = "Line Diagnostics" })

vim.keymap.set("t", "<esc><esc>", "<c-\\><c-n>", { desc = "Enter Normal Mode" })
vim.keymap.set("t", "<C-h>", nav_left, { desc = "Go to left window or Rex pane" })
vim.keymap.set("t", "<C-j>", nav_down, { desc = "Go to lower window or Rex pane" })
vim.keymap.set("t", "<C-k>", nav_up, { desc = "Go to upper window or Rex pane" })
vim.keymap.set("t", "<C-l>", nav_right, { desc = "Go to right window or Rex pane" })
