-- Use Bun where a project explicitly configures its formatter; otherwise keep Oxfmt.
local function select_web_formatter(bufnr)
	local root = vim.fs.root(bufnr, "bunfig.toml")
	if root then
		for _, line in ipairs(vim.fn.readfile(root .. "/bunfig.toml")) do
			if line:match("^%s*%[fmt%]%s*") then
				return { "bun_fmt" }
			end
		end
	end
	return { "oxfmt" }
end

return {
	"stevearc/conform.nvim",
	event = { "BufWritePre" },
	cmd = "ConformInfo",
	keys = {
		{
			"<leader>pf",
			function()
				require("conform").format()
			end,
			desc = "Format Buffer",
		},
	},
	config = function()
		require("conform").setup({
			format_on_save = {
				timeout_ms = 500,
				lsp_format = "fallback",
			},
			formatters = {
				bun_fmt = {
					command = "bun",
					args = { "fmt", "--no-script", "--stdin-filepath", "$FILENAME" },
					stdin = true,
					cwd = require("conform.util").root_file({ "bunfig.toml" }),
					require_cwd = true,
				},
			},
			formatters_by_ft = {
				lua = { "stylua" },
				python = { "ruff_organize_imports", "ruff_format" },
				go = { "goimports", "gofumpt" },
				javascript = select_web_formatter,
				javascriptreact = select_web_formatter,
				typescript = select_web_formatter,
				typescriptreact = select_web_formatter,
				json = select_web_formatter,
				jsonc = select_web_formatter,
				graphql = select_web_formatter,
				json5 = select_web_formatter,
				markdown = select_web_formatter,
				css = select_web_formatter,
				astro = { "prettier" },
				svelte = { "prettier" },
				vue = select_web_formatter,
				scss = select_web_formatter,
				yaml = select_web_formatter,
				html = select_web_formatter,
				sql = { "sqlfmt" },
				mysql = { "sqlfmt" },
				plsql = { "sqlfmt" },
				sh = { "shfmt" },
			},
		})
	end,
}
