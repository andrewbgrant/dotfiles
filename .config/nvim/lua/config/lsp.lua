-- Prevent runaway server logs from accumulating between sessions.
local log_path = vim.lsp.log.get_filename()
local stat = vim.uv.fs_stat(log_path)
if stat and stat.size > 10 * 1024 * 1024 then
	vim.fn.writefile({}, log_path)
end

vim.lsp.config("*", {
	capabilities = require("blink.cmp").get_lsp_capabilities(),
})

vim.lsp.enable({
	"bashls",
	"clangd",
	"gopls",
	"html",
	"jsonls",
	"lua_ls",
	"marksman",
	"oxlint",
	"pyrefly",
	"ruff",
	"rust_analyzer",
	"tailwindcss",
	"texlab",
	"tsc",
	"yamlls",
})
