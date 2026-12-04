--- Checks whether a project's .venv was created locally rather than shipped by
--- the repository. Real venvs are gitignored; a tracked one could contain a
--- malicious executable that would run as soon as a Python file opens.
---@param root string
---@return boolean
local function is_local_venv(root)
	local result = vim.system({ "git", "-C", root, "ls-files", "--", ".venv" }, { text = true }):wait()
	-- Outside a Git repository there is nothing to have shipped the venv.
	return result.code ~= 0 or vim.trim(result.stdout or "") == ""
end

--- Builds an LSP `cmd` that runs a Python tool from the project's local .venv,
--- then PATH, then the global venv, so servers work even when Neovim starts
--- outside an activated venv.
---@param name string
---@param args string[]
---@return fun(dispatchers: vim.lsp.rpc.Dispatchers, config: vim.lsp.ClientConfig): vim.lsp.rpc.PublicClient
return function(name, args)
	return function(dispatchers, config)
		local root = config.root_dir or vim.fn.getcwd()
		local candidates = {
			vim.fn.exepath(name),
			vim.fn.expand("~/.local/share/venv/bin/") .. name,
		}
		local project_tool = root .. "/.venv/bin/" .. name
		if vim.fn.executable(project_tool) == 1 and is_local_venv(root) then
			table.insert(candidates, 1, project_tool)
		end
		local executable = vim.iter(candidates):find(function(path)
			return path ~= "" and vim.fn.executable(path) == 1
		end) or name
		return vim.lsp.rpc.start(vim.list_extend({ executable }, args), dispatchers, { cwd = root })
	end
end
