--- Opens a branch picker and sends the selected revision to CodeDiff.
--- Local and remote refs are included so the comparison base does not need a local tracking branch.
---@param history boolean Whether to review each commit from the selected branch through HEAD.
local function pick_branch_diff(history)
	Snacks.picker.git_branches({
		all = true,
		title = history and "Review From Branch" or "Diff Against Branch",
		--- Closes the picker before opening CodeDiff with the selected Git revision.
		---@param picker snacks.Picker
		---@param item snacks.picker.finder.Item?
		confirm = function(picker, item)
			picker:close()
			if not item then
				return
			end

			local revision = item.branch or item.commit
			if not revision then
				return
			end

			local args = history and { "history", revision .. "..HEAD" } or { revision }
			vim.api.nvim_cmd({ cmd = "CodeDiff", args = args }, {})
		end,
	})
end

--- Draws a map of the file's changes down the right edge of the diff, with the visible part shaded.
local function draw_change_overview(tabpage)
	local session = require("codediff.api").get_session(tabpage)
	local win = session and session.modified.winid
	local overview = vim.t[tabpage].codediff_overview
	local is_open = overview and vim.api.nvim_win_is_valid(overview)
	if not win or not vim.api.nvim_win_is_valid(win) or #session.changes == 0 or session.result then
		if is_open then
			vim.api.nvim_win_close(overview, true)
		end
		return
	end

	--- Counts screen rows above a line, including filler lines and folds.
	local function rows_above(pane, line)
		return line > 1 and vim.api.nvim_win_text_height(pane, { end_row = line - 2 }).all or 0
	end
	local ranges = {}
	for _, change in ipairs(session.changes) do
		local old, new = change.original, change.modified
		local top = rows_above(win, new.start_line)
		-- The inline layout has no original window: deleted lines sit just above the new ones.
		local old_top = session.layout == "inline" and top or rows_above(session.original.winid, old.start_line)
		table.insert(ranges, { old_top, old_top + old.end_line - old.start_line, "CodeDiffExplorerStatDeletions" })
		table.insert(ranges, { top, rows_above(win, new.end_line), "CodeDiffExplorerStatInsertions" })
	end
	local visible_top = rows_above(win, vim.fn.line("w0", win))
	local visible_bottom = rows_above(win, vim.fn.line("w$", win) + 1)
	-- Shade with a foreground color, since the terminal stretches a background into the window padding.
	vim.api.nvim_set_hl(
		0,
		"CodeDiffOverviewVisible",
		{ fg = vim.api.nvim_get_hl(0, { name = "Visual", link = false }).bg }
	)

	local height = vim.api.nvim_win_get_height(win)
	local config = {
		relative = "win",
		win = win,
		row = 0,
		col = vim.api.nvim_win_get_width(win) - 1,
		width = 1,
		height = height,
		style = "minimal",
		border = "none",
		focusable = false,
		zindex = 20,
	}
	if is_open then
		vim.api.nvim_win_set_config(overview, config)
	else
		overview = vim.api.nvim_open_win(vim.api.nvim_create_buf(false, true), false, config)
		vim.bo[vim.api.nvim_win_get_buf(overview)].bufhidden = "wipe"
		vim.wo[overview].winhighlight = "NormalFloat:Normal"
		vim.t[tabpage].codediff_overview = overview
	end

	local buf, ns = vim.api.nvim_win_get_buf(overview), vim.api.nvim_create_namespace("user_codediff_overview")
	vim.api.nvim_buf_clear_namespace(buf, ns, 0, -1)
	vim.api.nvim_buf_set_lines(buf, 0, -1, false, vim.fn["repeat"]({ "" }, height))
	local rows_per_cell = math.max(vim.api.nvim_win_text_height(win, {}).all, height) / height
	for cell = 0, height - 1 do
		local top, bottom = cell * rows_per_cell, (cell + 1) * rows_per_cell
		local hl
		for _, range in ipairs(ranges) do
			if range[1] < range[2] and range[1] < bottom and range[2] > top then
				hl = hl and hl ~= range[3] and "CodeDiffStatusModified" or range[3]
			end
		end
		hl = hl or (visible_top < bottom and visible_bottom > top and "CodeDiffOverviewVisible")
		if hl then
			vim.api.nvim_buf_set_extmark(buf, ns, cell, 0, { virt_text = { { "▐", hl } }, virt_text_pos = "overlay" })
		end
	end
end

--- Toggles the clicked fold through CodeDiff's own `za` mapping, which keeps both panes in step.
function _G.codediff_click_fold()
	local pos = vim.fn.getmousepos()
	vim.api.nvim_set_current_win(pos.winid)
	vim.api.nvim_win_set_cursor(0, { pos.line, 0 })
	vim.cmd("silent! normal za")
end

--- The Snacks column, with its fold icon moved to a column of its own that also marks opened folds.
function _G.codediff_statuscolumn()
	local column = require("snacks.statuscolumn").get():gsub("%%@.-@", ""):gsub("%%#Folded#.-%%%*", "  ")
	return "%@v:lua.codediff_click_fold@"
		.. column:gsub("%%T$", "")
		.. '%#FoldColumn#%{v:virtnum || &foldexpr !~ "codediff" || !foldlevel(v:lnum) ? " "'
		.. ' : foldclosed(v:lnum) > 0 ? "" : foldlevel(v:lnum - 1) ? "│" : ""} %*%T'
end

local bar = { text = "▎" }

return {
	{
		"esmuellert/codediff.nvim",
		dependencies = { "MunifTanjim/nui.nvim" },
		cmd = "CodeDiff",
		init = function()
			local group = vim.api.nvim_create_augroup("user_codediff", { clear = true })
			vim.api.nvim_create_autocmd("User", {
				group = group,
				pattern = "CodeDiffRender",
				callback = function(event)
					for _, win in ipairs(vim.api.nvim_tabpage_list_wins(event.data.tabpage)) do
						vim.wo[win].cursorline = false
						if vim.wo[win].foldexpr:find("codediff") then
							vim.wo[win].statuscolumn = "%!v:lua.codediff_statuscolumn()"
						end
					end
					draw_change_overview(event.data.tabpage)
				end,
			})
			vim.api.nvim_create_autocmd({ "WinScrolled", "WinResized" }, {
				group = group,
				callback = function()
					if vim.t.codediff_overview then
						draw_change_overview(vim.api.nvim_get_current_tabpage())
					end
				end,
			})
		end,
		opts = {
			diff = {
				compact = true,
				compact_context_lines = 5,
				cycle_hunks_across_files = true,
			},
			explorer = {
				position = "left",
				width = 45,
				view_mode = "tree",
				flatten_dirs = false,
				line_stats = {
					enabled = true,
				},
			},
			history = {
				view_mode = "tree",
			},
			keymaps = {
				view = {
					stage_hunk = "<leader>gs",
					unstage_hunk = "<leader>gu",
				},
			},
		},
		keys = {
			{ "<leader>gd", "<cmd>CodeDiff<cr>", desc = "Diff" },
			{
				"<leader>gD",
				function()
					pick_branch_diff(false)
				end,
				desc = "Diff vs Branch",
			},
			{ "<leader>gf", "<cmd>CodeDiff file HEAD<cr>", desc = "File vs HEAD" },
			{ "<leader>gF", "<cmd>CodeDiff file HEAD~1<cr>", desc = "File vs HEAD~1" },
			{
				"<leader>gt",
				function()
					pick_branch_diff(true)
				end,
				desc = "Review From Branch",
			},
			{ "<leader>gh", "<cmd>CodeDiff history %<cr>", desc = "File History" },
			{ "<leader>gH", "<cmd>CodeDiff history<cr>", desc = "File History (all)" },
		},
	},

	{
		"NeogitOrg/neogit",
		cmd = "Neogit",
		dependencies = {
			"esmuellert/codediff.nvim",
			"folke/snacks.nvim",
		},
		opts = {
			treesitter_diff_highlight = true,
			word_diff_highlight = true,
			disable_context_highlighting = true,
			integrations = {
				codediff = true,
				diffview = false,
				snacks = true,
			},
			diff_viewer = "codediff",
		},
		keys = {
			{ "<leader>gg", "<cmd>Neogit<cr>", desc = "Neogit" },
		},
	},

	{
		"lewis6991/gitsigns.nvim",
		event = { "BufReadPre", "BufNewFile" },
		opts = {
			current_line_blame = false,
			signs = { add = bar, change = bar, delete = bar, topdelete = bar, changedelete = bar, untracked = bar },
			signs_staged = { add = bar, change = bar, delete = bar, topdelete = bar, changedelete = bar },
			on_attach = function(buffer)
				local gs = package.loaded.gitsigns
				local function map(mode, lhs, rhs, desc)
					vim.keymap.set(mode, lhs, rhs, { buffer = buffer, desc = desc })
				end

				map("n", "<leader>gs", gs.stage_hunk, "Stage Hunk")
				map("v", "<leader>gs", function()
					gs.stage_hunk({ vim.fn.line("."), vim.fn.line("v") })
				end, "Stage Lines")
				map("n", "<leader>gb", function()
					gs.blame_line({ full = true })
				end, "Blame Line")
				map("n", "<leader>gr", gs.reset_hunk, "Reset Hunk")
				map("v", "<leader>gr", function()
					gs.reset_hunk({ vim.fn.line("."), vim.fn.line("v") })
				end, "Reset Lines")
				map("n", "<leader>gv", gs.preview_hunk, "Preview Hunk")
				map("n", "]h", function()
					if vim.wo.diff then
						vim.cmd.normal({ "]c", bang = true })
					else
						gs.nav_hunk("next", { target = "all" })
					end
				end, "Next Hunk")

				map("n", "[h", function()
					if vim.wo.diff then
						vim.cmd.normal({ "[c", bang = true })
					else
						gs.nav_hunk("prev", { target = "all" })
					end
				end, "Prev Hunk")
			end,
		},
	},
}
