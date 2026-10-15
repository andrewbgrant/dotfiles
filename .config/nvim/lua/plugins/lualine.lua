return {
	"nvim-lualine/lualine.nvim",
	event = "VimEnter",
	config = function()
		require("lualine").setup({
			options = {
				icons_enabled = true,
				theme = "auto",
				section_separators = { left = "", right = "" },
				component_separators = { left = "", right = "" },
				globalstatus = false,
			},

			sections = {
				lualine_a = { { "mode" } },
				lualine_b = {
					{
						"filename",
						path = 1,
						symbols = {
							modified = "[+]",
							readonly = "[-]",
							unnamed = "[No Name]",
							newfile = "[New]",
						},
					},

					{
						"diagnostics",
						sources = { "nvim_diagnostic" },
						symbols = { error = "", warn = "", info = "", hint = "" },
					},
				},
				lualine_c = {},
				lualine_x = { { "diff" } },
				lualine_y = { { "branch" } },
				lualine_z = { "%l/%L" },
			},
			inactive_sections = {
				lualine_a = {},
				lualine_b = {
					{
						"filename",
						path = 1,
						symbols = {
							modified = "[+]",
							readonly = "[-]",
							unnamed = "[No Name]",
							newfile = "[New]",
						},
					},
				},
				lualine_c = {},
			},
		})
	end,
}
