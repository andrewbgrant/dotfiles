return {
	{
		"folke/todo-comments.nvim",
		event = "BufReadPost",
		dependencies = { "nvim-lua/plenary.nvim" },
		opts = {},
	},

	{
		"echasnovski/mini.hipatterns",
		event = "BufReadPost",
		opts = function()
			local hi = require("mini.hipatterns")
			return {
				tailwind = {
					enabled = true,
					ft = {
						"astro",
						"css",
						"heex",
						"html",
						"html-eex",
						"javascript",
						"javascriptreact",
						"rust",
						"svelte",
						"typescript",
						"typescriptreact",
						"vue",
					},
					style = "full",
				},
				highlighters = {
					hex_color = hi.gen_highlighter.hex_color({ priority = 2000 }),
					shorthand = {
						pattern = "()#%x%x%x()%f[^%x%w]",
						group = function(_, _, data)
							---@type string
							local match = data.full_match
							local r, g, b = match:sub(2, 2), match:sub(3, 3), match:sub(4, 4)
							local hex_color = "#" .. r .. r .. g .. g .. b .. b

							return MiniHipatterns.compute_hex_color_group(hex_color, "bg")
						end,
						extmark_opts = { priority = 2000 },
					},
				},
			}
		end,
	},

	{
		"stevearc/aerial.nvim",
		opts = {
			attach_mode = "global",
			show_guides = true,
			layout = {
				default_direction = "prefer_left",
				placement = "window",
				resize_to_content = false,
				min_width = 25,
				max_width = 25,
			},
			guides = {
				mid_item = " ├─",
				last_item = " └─",
				nested_top = " │ ",
				whitespace = "   ",
			},
			close_automatic_events = {
				"unfocus",
				"switch_buffer",
			},
			open_automatic = function()
				local aerial = require("aerial")
				return vim.api.nvim_win_get_width(0) > 80 and not aerial.was_closed()
			end,
		},
		keys = {
			{ "<leader>pa", "<cmd>AerialToggle<cr>", desc = "Aerial (Symbols)" },
		},
	},

	{
		"echasnovski/mini.cursorword",
		version = "*",
		event = "BufReadPost",
		opts = {},
	},

	{
		"MeanderingProgrammer/render-markdown.nvim",
		ft = { "markdown", "codecompanion" },
		dependencies = { "nvim-treesitter/nvim-treesitter", "echasnovski/mini.icons" },
		opts = {
			completions = { blink = { enabled = true } },
			code = { width = "block" },
			heading = {
				backgrounds = {
					"NONE",
					"NONE",
					"NONE",
					"NONE",
					"NONE",
					"NONE",
				},
			},
			latex = {
				enabled = true,
				converter = "latex2text",
				highlight = "RenderMarkdownMath",
			},
		},
	},
}
