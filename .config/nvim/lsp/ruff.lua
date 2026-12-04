return {
	name = "ruff",
	cmd = require("config.python_tool")("ruff", { "server" }),
	filetypes = { "python" },
	root_markers = { "pyproject.toml", "setup.py", ".git" },
	init_options = {
		settings = {
			-- Project ruff config wins; these rules only apply where none exists.
			configurationPreference = "filesystemFirst",
			lint = {
				select = { "E4", "E7", "E9", "F", "I", "UP", "RUF010" },
			},
		},
	},
}
