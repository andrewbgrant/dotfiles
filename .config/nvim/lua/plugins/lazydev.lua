-- Gives lua_ls the Neovim runtime and plugin types, so its undefined-global,
-- undefined-field, and deprecated diagnostics can stay on for this config.
return {
	"folke/lazydev.nvim",
	ft = "lua",
	opts = {
		library = {
			{ path = "${3rd}/luv/library", words = { "vim%.uv" } },
			{ path = "snacks.nvim", words = { "Snacks" } },
			{ path = "mini.hipatterns", words = { "MiniHipatterns" } },
		},
	},
}
