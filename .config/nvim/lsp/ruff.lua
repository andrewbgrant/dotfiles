return {
    name = "ruff",
    cmd = { "ruff", "server" },
    filetypes = { "python" },
    root_markers = { "pyproject.toml", "setup.py", ".git" },
    init_options = {
        settings = {
            lint = {
                select = { "E4", "E7", "E9", "F", "I", "UP", "RUF010" },
            },
        },
    },
}
