return {
	{
		dir = "~/Developer/spacecowboy.nvim",
		lazy = false,
		priority = 1000,
		config = function()
			require("spacecowboy").setup({})
			vim.cmd.colorscheme("spacecowboy")
		end,
	},
}
