-- Single source for picker and grep exclusions. Snacks passes these globs to
-- fd/rg, and is_picker_excluded_path applies them to each segment below cwd so the
-- Git-status and recent-file sources honor them too. Keep entries lowercase.
local picker_excludes = {
	".git",
	".ds_store",
	".env",
	".env.*",
	"*.avif",
	"*.bmp",
	"*.gif",
	"*.heic",
	"*.ico",
	"*.jpeg",
	"*.jpg",
	"*.png",
	"*.svg",
	"*.tiff",
	"*.webp",
	"*.lock",
	"bun.lock*",
	"package-lock.json",
	"pnpm-lock.yaml",
	"*.csv",
	"*.xlsx",
}

local picker_exclude_matchers = vim.tbl_map(vim.glob.to_lpeg, picker_excludes)

--- Checks a path against picker_excludes, case-insensitively, segment by segment.
--- Absolute paths are made relative to cwd first so directories above the
--- project (e.g. a parent named `.env`) never hide every result.
---@param path string
---@param cwd? string
---@return boolean
local function is_picker_excluded_path(path, cwd)
	if vim.startswith(path, "/") then
		path = (cwd and vim.fs.relpath(cwd, path)) or vim.fs.basename(path)
	end
	for segment in path:lower():gmatch("[^/]+") do
		for _, matcher in ipairs(picker_exclude_matchers) do
			if matcher:match(segment) then
				return true
			end
		end
	end
	return false
end

-- Custom options open_smart_file_search passes through to its finder and transform.
---@class snacks.picker.Config
---@field file_search_cwd? string
---@field file_search_source_ranks? table<integer, integer>
---@field file_search_stat_sources? table<integer, boolean>

--- Groups Snacks grep matches under one synthetic header per file.
---@param opts snacks.picker.grep.Config
---@param ctx snacks.picker.finder.ctx
---@return snacks.picker.finder.result
local function find_grouped_grep(opts, ctx)
	local finder = require("snacks.picker.source.grep").grep(opts, ctx)
	return function(add)
		local previous_file
		finder(function(item)
			if is_picker_excluded_path(item.file, item.cwd) then
				return
			end
			local file_key = (item.cwd or "") .. "\0" .. item.file
			if file_key ~= previous_file then
				previous_file = file_key
				add({
					cwd = item.cwd,
					file = item.file,
					pos = item.pos,
					text = item.file,
					grep_file_header = true,
				})
			end
			add(item)
		end)
	end
end

--- Formats grouped grep headers and indented line matches.
---@param item snacks.picker.Item
---@param picker snacks.Picker
---@return snacks.picker.Highlight[]
local function format_grouped_grep(item, picker)
	if item.grep_file_header then
		local pos = item.pos
		item.pos = nil
		local formatted = Snacks.picker.format.filename(item, picker)
		item.pos = pos
		return formatted
	end

	local formatted = {
		{ "   ", "SnacksPickerDir" },
		{ ":", "SnacksPickerDelim" },
		{ tostring(item.pos[1]), "SnacksPickerRow" },
		{ "  " },
	}
	if item.positions then
		local offset = Snacks.picker.highlight.offset(formatted)
		Snacks.picker.highlight.matches(formatted, item.positions, offset)
	end
	Snacks.picker.highlight.format(item, item.line, formatted)
	return formatted
end

--- Checks whether an LSP symbol points to an imported binding.
---@param item snacks.picker.finder.Item
---@return boolean
local function is_imported_lsp_symbol(item)
	if not item.buf or not item.pos then
		return false
	end

	local ok, node = pcall(vim.treesitter.get_node, {
		bufnr = item.buf,
		pos = { item.pos[1] - 1, item.pos[2] },
	})
	while ok and node do
		local node_type = node:type()
		if node_type == "import_statement" or node_type == "import_from_statement" then
			return true
		end
		node = node:parent()
	end
	return false
end

--- Checks whether a symbol is an anonymous callback wrapper.
---@param item snacks.picker.finder.Item
---@return boolean
local function is_lsp_callback_wrapper(item)
	local name = item.name or ""
	return name == "<function>" or name:match("%f[%w]callback$") ~= nil
end

--- Checks whether a symbol should be hidden from the symbol picker.
---
--- TypeScript servers report imports, nested constants, and anonymous
--- callbacks as ordinary symbols. Callback wrappers are hidden, and variables
--- are kept only at file scope (looking through callback wrappers) when they
--- are not imports.
---@param item snacks.picker.finder.Item
---@return boolean
local function is_hidden_lsp_symbol(item)
	if is_lsp_callback_wrapper(item) then
		return true
	end
	if item.kind == "Variable" or item.kind == "Constant" then
		local parent = item.parent
		while parent and is_lsp_callback_wrapper(parent) do
			parent = parent.parent
		end
		return not (parent and parent.root) or is_imported_lsp_symbol(item)
	end
	return false
end

--- Keeps LSP symbols focused on named code structure, re-parenting kept
--- symbols past every hidden ancestor so the tree never points at a gap.
---@param item snacks.picker.finder.Item
---@return boolean
local function keep_lsp_symbol(item)
	if is_hidden_lsp_symbol(item) then
		return false
	end
	local parent = item.parent
	while parent and not parent.root and is_hidden_lsp_symbol(parent) do
		parent = parent.parent
	end
	item.parent = parent
	return true
end

-- Live grep sources group matches under one header per file. Live mode sends the
-- query to rg, so the matcher never filters headers apart from their lines.
local grouped_grep = {
	exclude = picker_excludes,
	finder = find_grouped_grep,
	format = format_grouped_grep,
	matcher = { sort = false },
}

--- Finds the directory used by directory-scoped file pickers.
---@return string
local function current_file_search_dir()
	local ok, oil = pcall(require, "oil")
	if ok then
		local dir = oil.get_current_dir()
		if dir then
			return dir
		end
	end

	return vim.fn.expand("%:p:h")
end

--- Adds Git status items without changing the picker away from its search directory.
---@param opts snacks.picker.git.status.Config
---@param ctx snacks.picker.finder.ctx
---@return snacks.picker.finder.result
local function find_git_status_for_file_search(opts, ctx)
	local finder = require("snacks.picker.source.git").status(opts, ctx)
	ctx.picker:set_cwd(assert(opts.file_search_cwd))
	return finder
end

--- Keeps scoped files unique while retaining source rank and Git status.
---@param item snacks.picker.finder.Item
---@param ctx snacks.picker.finder.ctx
---@return boolean|nil
local function keep_scoped_unique_file(item, ctx)
	local path = Snacks.picker.util.path(item)
	local cwd = assert(ctx.picker.opts.file_search_cwd)
	if path and not vim.startswith(path, "/") then
		path = vim.fs.joinpath(cwd, path)
	end
	path = path and vim.fs.normalize(path)
	if not path then
		return false
	end
	-- fd results exist and open buffers may be unsaved; only recent files and
	-- Git status (deleted files) can point at paths that are gone.
	if ctx.picker.opts.file_search_stat_sources[item.source_id] and not vim.uv.fs_stat(path) then
		return false
	end
	local relative_path = vim.fs.relpath(cwd, path)
	if not relative_path or relative_path == ".." or vim.startswith(relative_path, "../") then
		return false
	end

	if is_picker_excluded_path(relative_path) then
		return false
	end

	ctx.meta.file_search_items = ctx.meta.file_search_items or {}
	local existing = ctx.meta.file_search_items[path]
	if existing then
		if item.status then
			existing.status = item.status
		end
		return false
	end

	item.file_search_rank = ctx.picker.opts.file_search_source_ranks[item.source_id] or 0
	ctx.meta.file_search_items[path] = item
end

--- Boosts useful initial results without overwhelming typed fuzzy matches.
---@param matcher snacks.picker.Matcher
---@param item snacks.picker.Item
local function rank_smart_file(item, matcher)
	local rank = item.file_search_rank or 0
	if matcher:empty() then
		item.score = item.score + rank * 20 - item.idx * 0.000001
	else
		item.score = item.score + rank
		if item.status then
			item.score = item.score + 1
		end
	end
end

--- Opens Snacks smart file search with Git status enrichment and project-aware icons.
---@param cwd? string
---@param include_open_files? boolean
local function open_smart_file_search(cwd, include_open_files)
	-- Resolve symlinks (e.g. ~/.config/nvim -> ~/dotfiles/...) so Git status paths,
	-- which use the real repo root, stay inside cwd.
	cwd = vim.fs.normalize(vim.uv.fs_realpath(cwd or vim.uv.cwd() or ".") or cwd or ".")
	local sources = {}
	local source_ranks = {}
	local stat_sources = {}
	local function add_source(source, rank, may_be_missing)
		sources[#sources + 1] = source
		source_ranks[#sources] = rank
		stat_sources[#sources] = may_be_missing
	end
	if include_open_files ~= false then
		add_source("buffers", 3, false)
		add_source("recent", 2, true)
	end
	if Snacks.git.get_root(cwd) then
		add_source({
			finder = find_git_status_for_file_search,
			format = "file",
			preview = "file",
		}, 1, true)
	end
	add_source("files", 0, false)

	Snacks.picker.smart({
		cwd = cwd,
		file_search_cwd = cwd,
		file_search_source_ranks = source_ranks,
		file_search_stat_sources = stat_sources,
		exclude = picker_excludes,
		filter = { cwd = true },
		multi = sources,
		matcher = {
			on_match = function(matcher, item)
				rank_smart_file(item, matcher)
			end,
		},
		transform = keep_scoped_unique_file,
	})
end

return {

	{
		"folke/snacks.nvim",
		priority = 1000,
		lazy = false,
		dependencies = { { "nvim-mini/mini.icons", opts = {} } },
		opts = {
			bigfile = { enabled = true },
			quickfile = { enabled = true },
			bufdelete = { enabled = true },
			statuscolumn = { enabled = true },
			lazygit = {
				enabled = true,
				win = {
					style = "lazygit", -- keep the style (optional)
					width = 0.97, -- fraction of editor width (1 or <= 1)
					height = 0.97, -- fraction of editor height
					border = "rounded", -- or "none" to remove the border
				},
			},
			gh = {},
			input = { enabled = true },
			image = { enabled = true },
			terminal = {
				enabled = true,
				win = {
					keys = {
						term_toggle = {
							"<c-/>",
							"hide",
							mode = "t",
							desc = "Hide terminal",
						},
						term_toggle_alt = {
							"<c-_>",
							"hide",
							mode = "t",
							desc = "Hide terminal",
						},
					},
				},
			},
			picker = {
				enabled = true,
				ui_select = true,
				sources = {
					grep = grouped_grep,
					grep_buffers = grouped_grep,
					-- grep_word filters results after searching, which would split
					-- file headers from their lines, so it keeps the plain layout.
					grep_word = { exclude = picker_excludes },
				},
				layout = {
					preset = "default",
					layout = {
						width = 0.92,
					},
				},
				formatters = {
					file = {
						filename_first = true,
						filename_only = false,
						icon_width = 2,
						git_status_hl = false,
					},
				},
			},
			notifier = {
				enabled = true,
				style = "minimal",
			},
		},

        -- stylua: ignore
        keys = {
            { "<c-x>",            function() Snacks.bufdelete() end,                                                  desc = "delete buffer" },
            -- { "<c-d>",            function() Snacks.bufdelete.other() end,                                            desc = "delete all other buffer" },
            { "<leader>lg",        function() Snacks.lazygit() end,                                                    desc = "Lazygit" },

            -- Top Pickers & Explorer
            { "<leader><leader>", function() open_smart_file_search(nil, true) end,                                   desc = "Find Files" },
            { "<leader>ff",       function() Snacks.picker.files({ exclude = picker_excludes }) end,                  desc = "Find Files (plain)" },
            { "<leader>b",        function() Snacks.picker.buffers({ sort_lastused = false }) end, desc = "Buffers" },
            { "<leader>fc",       function() open_smart_file_search(vim.fn.stdpath("config"), false) end,              desc = "Find Config File" },
            { "<leader>fj",       function() Snacks.picker.jumps() end,                                               desc = "Jumps" },
            -- Grep
            { "<leader>fg",       function() Snacks.picker.grep() end,                                                desc = "Grep" },
            { "<leader>fG",       function() Snacks.picker.grep_buffers() end,                                        desc = "Grep Buffers" },
            -- search
            { "<leader>fd",       function() Snacks.picker.diagnostics() end, desc = "Diagnostics" },
            { "<leader>fD",       function() Snacks.picker.diagnostics_buffer() end, desc = "Buffer Diagnostics" },
            { "<leader>fh",       function() Snacks.picker.help() end,                                                desc = "Help Pages" },
            { "<leader>n",        function() Snacks.picker.notifications() end,                                       desc = "Notifications" },
            -- LSP
            { "<leader>fs",       function() Snacks.picker.lsp_symbols({
                filter = {
                    default = {
                        "Class",
                        "Constant",
                        "Enum",
                        "Field",
                        "Function",
                        "Interface",
                        "Method",
                        "Module",
                        "Namespace",
                        "Package",
                        "Struct",
                        "Trait",
                        "Variable",
                    },
                },
                transform = keep_lsp_symbol,
            }) end,                                         desc = "LSP Symbols" },
            { "<leader>fS",       function() Snacks.picker.lsp_workspace_symbols() end,                               desc = "LSP Workspace Symbols" },
            { "<leader>fr",       function() Snacks.picker.lsp_references() end,                                      nowait = true,                   desc = "References" },
            { "<leader>fi",       function() Snacks.picker.lsp_implementations() end,                                 desc = "Goto Implementation" },
            { "gd",               function() Snacks.picker.lsp_definitions() end,                                     desc = "Goto Definition" },
            { "gD",               function() Snacks.picker.lsp_declarations() end,                                    desc = "Goto Declaration" },

            { "<leader>gi", function() Snacks.picker.gh_issue() end, desc = "GitHub Issues (open)" },
            { "<leader>gI", function() Snacks.picker.gh_issue({ state = "all" }) end, desc = "GitHub Issues (all)" },
            { "<leader>gp", function() Snacks.picker.gh_pr() end, desc = "GitHub Pull Requests (open)" },
            { "<leader>gP", function() Snacks.picker.gh_pr({ state = "all" }) end, desc = "GitHub Pull Requests (all)" },

            -- Directory-scoped search (Oil or current buffer's directory)
            {
                "<leader>.",
                function() open_smart_file_search(current_file_search_dir(), false) end,
                desc = "Find Files (current dir)"
            },
            {
                "<leader>,",
                function() Snacks.picker.grep({ dirs = { current_file_search_dir() } }) end,
                desc = "Grep (current dir)"
            },

            { "<c-/>",             function() Snacks.terminal() end,                                                   desc = "Toggle Terminal" },
            { "<c-_>",             function() Snacks.terminal() end,                                                   desc = "which_key_ignore" },

            { "<leader>fk",       function() Snacks.picker.keymaps() end,                                             desc = "Keymaps" },
            {
                "<leader>pC",
                function()
                    local original = vim.g.colors_name or "default"
                    local background = vim.o.background
                    local chosen = false
                    local open = true
                    Snacks.picker.colorschemes({
                        layout = { preset = "vscode", layout = { width = 0.35, max_width = 70, height = 0.35 } },
                        on_change = function(_, item)
                            if item then
                                vim.schedule(function()
                                    if open then vim.cmd.colorscheme(item.text) end
                                end)
                            end
                        end,
                        on_close = function()
                            open = false
                            if not chosen then
                                vim.schedule(function()
                                    vim.cmd.colorscheme(original)
                                    vim.o.background = background
                                end)
                            end
                        end,
                        confirm = function(picker, item)
                            chosen = item ~= nil
                            picker:close()
                            if item then
                                vim.schedule(function() vim.cmd.colorscheme(item.text) end)
                            end
                        end,
                    })
                end,
                desc = "Colorschemes (live preview)",
            },

            {
                "<leader>o",
                function()
                    require("lazy").load({ plugins = { "oil.nvim" } })
                    local find_command = {
                        "fd",
                        "--type",
                        "d",
                        "--max-depth",
                        "4",
                        "--exclude",
                        "node_modules",
                        "--color",
                        "never",
                    }

                    vim.fn.jobstart(find_command, {
                        stdout_buffered = true,
                        on_stdout = function(_, data)
                            if data then
                                local filtered = vim.tbl_filter(function(el)
                                    return el ~= ""
                                end, data)

                                local items = {}
                                for _, v in ipairs(filtered) do
                                    table.insert(items, { text = v })
                                end

                                Snacks.picker.pick({
                                    source = "directories",
                                    items = items,
                                    layout = { preset = "select" },
                                    format = "text",
                                    confirm = function(picker, item)
                                        picker:close()
                                        local directory = vim.fn.fnamemodify(item.text, ":p")
                                        vim.cmd({ cmd = "Oil", args = { directory } })
                                    end,
                                })
                            end
                        end,
                    })
                end,
                desc = "Open Directories"
            },

        },
	},
}
