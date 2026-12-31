type SimpleCommand = {
	words: string[];
	/** The command before it in a pipeline, whose output it reads. */
	pipedFrom?: SimpleCommand;
};

/** Heredoc bodies are input to a command, not commands. */
function withoutHeredocs(command: string): string {
	return command.replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\2\b/g, "");
}

/** A shell command as it reads: heredoc bodies and a leading `cd <folder> &&` dropped, one line. */
export function shownCommand(command: string): string {
	return withoutHeredocs(command)
		.replace(/^\s*cd\s+\S+\s*(?:&&|;)\s*/, "")
		.trim()
		.replace(/\s*\n\s*/g, "; ");
}

type Wait = {
	/** What it checks, such as `build.log` or `localhost:3000`. */
	target?: string;
	/** How long it sleeps, or the most a loop sleeps when its rounds are counted. */
	seconds?: number;
	loop: boolean;
	/** The command that runs afterwards. */
	rest: string;
};

/** The wait a command starts with: `sleep 60`, or a loop that sleeps until a check passes. */
export function waitIn(command: string): Wait | undefined {
	const text = shownCommand(command).replace(/^(?:\w+=\S*\s*;\s*)+/, "");
	const sleep = text.match(/^sleep\s+(\d+)\s*(?:;|&&|$)/);
	// A short pause isn't what the command is about.
	if (sleep) return Number(sleep[1]) < 10 ? undefined : { seconds: Number(sleep[1]), loop: false, rest: text.slice(sleep[0].length).trim() };
	const loop = text.match(/^(?:for\s+\w+\s+in\s+([^;]+)|(?:while|until)\s(.*?));\s*do\b((?:(?!;\s*done\b).)*?)\bsleep\s+([\d.]+)\s*;\s*done\b/);
	if (!loop) return undefined;
	const [whole, rounds, condition, body, pause] = loop;
	// A `for` loop that never breaks repeats work rather than waiting.
	if (rounds && !/\bbreak\b/.test(body)) return undefined;
	const check = condition ?? body;
	const file = check.match(/(?:^|[\s;&|])(?:grep|rg|test|\[)\s([^;&|]*)/)?.[1].replace(/\s\d?>.*$|\s*\]\s*$/g, "").trim().split(/\s+/).at(-1);
	const target = check.match(/\b(?:localhost|127\.0\.0\.1):\d+/)?.[0] ?? file?.replace(/["']/g, "").split("/").at(-1);
	const range = rounds?.match(/^\{(\d+)\.\.(\d+)\}|^\$\(seq\s+(?:(\d+)\s+)?(\d+)\)/);
	const count = range ? Number(range[2] ?? range[4]) - Number(range[1] ?? range[3] ?? 1) + 1 : undefined;
	return {
		target: target && /^[\w.:@-]+$/.test(target) ? target : undefined,
		seconds: count && count * Number(pause),
		loop: true,
		rest: text.slice(whole.length).replace(/^\s*(?:;|&&)/, "").trim(),
	};
}

/** Where the quoted string, backticks or `$(…)` starting at `start` ends, or the end of the text when it never closes. */
function endOfQuoted(text: string, start: number): number {
	const substitution = text.startsWith("$(", start);
	const close = substitution ? ")" : text[start];
	let depth = 1;
	for (let i = start + (substitution ? 2 : 1); i < text.length; i++) {
		const character = text[i];
		if (character === "\\" && close !== "'") i++;
		else if (character === close) {
			if (--depth === 0) return i + 1;
		} else if (close === "'" || close === "`") continue;
		else if (text.startsWith("$(", i) || (substitution && /["'`]/.test(character))) i = endOfQuoted(text, i) - 1;
		else if (substitution && character === "(") depth++;
	}
	return text.length;
}

/**
 * The simple commands in a shell line, in order. Quotes and `$(…)` stay inside their word, and subshells,
 * loops and functions are flattened into the commands they hold. Enough to name what ran, not a full parser.
 */
function simpleCommands(source: string): SimpleCommand[] {
	const text = withoutHeredocs(source);
	const commands: SimpleCommand[] = [];
	let command: SimpleCommand = { words: [] };
	let word: string | undefined;
	function endWord(): void {
		if (word !== undefined) command.words.push(word);
		word = undefined;
	}
	function endCommand(piped = false): void {
		endWord();
		if (command.words.length) commands.push(command);
		command = { words: [], pipedFrom: piped ? command : undefined };
	}
	for (let i = 0; i < text.length; i++) {
		const character = text[i];
		const next = text[i + 1];
		if (character === "\\") {
			if (next !== "\n") word = (word ?? "") + (next ?? "");
			i++;
		} else if (/["'`]/.test(character) || (character === "$" && next === "(")) {
			const end = endOfQuoted(text, i);
			const quoted = text.slice(i, end);
			word = (word ?? "") + (/["']/.test(character) ? quoted.slice(1, -1) : quoted);
			i = end - 1;
		} else if (character === "#" && word === undefined) {
			const lineEnd = text.indexOf("\n", i);
			i = (lineEnd === -1 ? text.length : lineEnd) - 1;
		} else if (character === "(" && word?.endsWith("=")) {
			// `names=(…)` sets an array.
			const close = text.indexOf(")", i);
			i = close === -1 ? text.length : close;
		} else if (character === "(" && next === ")") {
			// `name() {` defines a function: its name isn't a command, but its body holds some.
			word = undefined;
			i++;
		} else if (character === "&" && (next === ">" || text[i - 1] === ">")) {
			word = (word ?? "") + character;
		} else if (character === "|" && next !== "|") {
			if (next === "&") i++;
			endCommand(true);
		} else if (/[;&|\n()]/.test(character)) {
			endCommand();
			if (next === character && character !== "\n") i++;
		} else if (/\s/.test(character)) {
			endWord();
		} else {
			word = (word ?? "") + character;
		}
	}
	endCommand();
	return commands.map((parsed) => ({ ...parsed, words: programWords(parsed.words) })).filter(({ words }) => words.length > 0);
}

/** A command's words from its program on, without shell keywords, `VAR=value`s and wrappers such as `timeout 60`. */
function programWords(words: string[]): string[] {
	let rest = words;
	while (rest.length) {
		const [first] = rest;
		if (["for", "case", "select", "done", "fi", "esac", "}", "function"].includes(first)) return [];
		if (["do", "then", "else", "elif", "if", "while", "until", "!", "{", "time", "nohup", "exec"].includes(first) || /^\w+\+?=/.test(first)) {
			rest = rest.slice(1);
		} else if (first === "timeout" || first === "env" || first === "sudo") {
			rest = rest.slice(1);
			while (rest[0]?.startsWith("-")) rest = rest.slice(/^-[ksuCg]$/.test(rest[0]) ? 2 : 1);
			if (first === "timeout") rest = rest.slice(1);
		} else break;
	}
	return rest;
}

function programOf({ words }: SimpleCommand): string {
	return words[0].split("/").at(-1) ?? "";
}

/** Commands that only prepare, announce or tidy up, named only when nothing else ran, the ones that change files first. */
const fileSetup = new Set(["mkdir", "cp", "mv", "rm", "rmdir", "touch", "ln", "chmod"]);
const quietSetup = new Set([
	"cd", "pushd", "popd", "export", "unset", "local", "declare", "shift", "ulimit", "source", ".", "set", "trap", "wait", "exit", "return", "break", "continue", "sleep",
	"true", "false", ":", "read", "test", "[", "[[", "echo", "printf", "pwd", "which", "command", "type", "wc",
]);
/** Programs that shape what a pipeline prints. */
const pipelineFilters = new Set(["head", "tail", "wc", "sort", "uniq", "tr", "cut", "grep", "rg", "sed", "awk", "cat", "tee", "column", "less", "xargs"]);

function isQuiet(command: SimpleCommand): boolean {
	// `cat > script` writes the script run next.
	return quietSetup.has(programOf(command)) || (programOf(command) === "cat" && command.words.some((word) => word.startsWith(">")));
}

/** The command a shell call is about, or undefined when it only runs something a variable or function names. */
function mainCommand(source: string): string[] | undefined {
	const commands = simpleCommands(source).filter((command) => {
		if (!/^[\w.+:@~[\]-]+$/.test(programOf(command))) return false;
		// Later parts of a pipeline count only when fed by `echo` or `printf`, as in `printf … | python3`.
		return !command.pipedFrom || (!pipelineFilters.has(programOf(command)) && /^(?:echo|printf)$/.test(command.pipedFrom.words[0] ?? ""));
	});
	const main =
		commands.find((command) => !isQuiet(command) && !fileSetup.has(programOf(command))) ??
		commands.find((command) => fileSetup.has(programOf(command))) ??
		commands.find((command) => !["cd", "set", "export"].includes(programOf(command)));
	return main?.words;
}

/** Tools whose subcommand says what they did, `git status` or `bun test`, with their options that take a separate value. */
const toolsNamedWithSubcommand: Record<string, string[]> = {
	git: ["-C", "-c", "--git-dir", "--work-tree"],
	bun: ["--cwd", "--env-file", "--filter", "-r", "--preload"],
	bunx: ["-p", "--package"],
	npm: ["--prefix", "-w", "--workspace"],
	npx: ["-p", "--package"],
	pnpm: ["-C", "--dir", "--filter", "-F"],
	yarn: ["--cwd"],
	gh: ["-R", "--repo"],
	rex: ["-s", "-S"],
	docker: ["--context", "-H"],
	cargo: [],
	go: ["-C"],
	uv: ["--directory", "--project"],
	"playwright-cli": ["-s"],
	brew: [],
};

/** The first words after a tool that aren't options; none for inline code, as in `bun -e '…'`. */
function subcommandsOf(words: string[], optionsWithValue: string[]): string[] {
	const subcommands: string[] = [];
	for (let i = 1; i < words.length && subcommands.length < 2; i++) {
		const word = words[i];
		if (["-e", "--eval", "-p", "--print"].includes(word) && !optionsWithValue.includes(word)) break;
		if (optionsWithValue.includes(word)) i++;
		else if (word.startsWith("-")) continue;
		else if (/^[\w.:@~/-]+$/.test(word)) subcommands.push(word.includes("/") && !word.startsWith("@") ? (word.split("/").at(-1) ?? word) : word);
		else break;
	}
	return subcommands;
}

/** Programs that run a script, with the letters of their options that take its code instead, as in `python -c '…'`. */
const interpreters: Record<string, string> = { python: "c", python3: "c", ipython: "c", node: "ep", ruby: "e", bash: "c", sh: "c", zsh: "c" };

/** What an interpreter ran: `VCC.py`, `-m pytest`, `-c` for inline code, or nothing for code from its input. */
function scriptOf(words: string[], inlineOptions: string): string | undefined {
	for (let i = 1; i < words.length; i++) {
		const word = words[i];
		if (word === "-m" && words[0].includes("python")) return words[i + 1] ? `-m ${words[i + 1]}` : undefined;
		if (/^-[a-zA-Z]+$/.test(word) && inlineOptions.includes(word.at(-1) ?? "")) return `-${word.at(-1)}`;
		if (word === "--eval" || word === "--print") return "-e";
		if (["-W", "-X", "-r", "--require", "--import", "--env-file"].includes(word)) i++;
		else if (!word.startsWith("-")) return /^[\w.:@~/ -]+$/.test(word) ? word.split("/").at(-1) : undefined;
	}
	return undefined;
}

/** Each call's activity with the command it was read from, which still grows while the call streams in. */
const knownActivities = new WeakMap<Record<string, unknown>, { command: string; activity: string }>();

/**
 * What a call did, as a name the summary counts: a shell command counts as reading, searching,
 * listing or editing when its main program does that, and otherwise as `bash:<program>`, so a run
 * of shell calls reads as "ran git status, python3" rather than "ran 2 commands".
 */
export function activityOf(name: string, args: Record<string, unknown> | undefined): string {
	if (name !== "bash" || typeof args?.command !== "string") return name;
	// Summaries are drawn again on every frame, so each command is parsed once.
	const known = knownActivities.get(args);
	if (known?.command === args.command) return known.activity;
	const activity = shellActivity(args.command);
	knownActivities.set(args, { command: args.command, activity });
	return activity;
}

function shellActivity(command: string): string {
	// What follows a wait says more than the check it repeats.
	const words = mainCommand(waitIn(command)?.rest || command);
	if (!words) return "bash:command";
	const program = words[0].split("/").at(-1) ?? "";
	if ((program === "sed" || program === "perl") && words.some((word) => /^-[a-zA-Z]*i(?:\.\w+)?$/.test(word))) return "shell edit";
	if (["cat", "head", "tail", "sed", "bat", "nl"].includes(program)) return "read";
	if (["rg", "grep", "fd", "find"].includes(program)) return "grep";
	if (["ls", "tree", "eza"].includes(program)) return "ls";
	if (Object.hasOwn(interpreters, program)) {
		const script = scriptOf(words, interpreters[program]);
		return `bash:${script ? `${program} ${script}` : program}`;
	}
	const optionsWithValue = Object.hasOwn(toolsNamedWithSubcommand, program) ? toolsNamedWithSubcommand[program] : undefined;
	const subcommands = optionsWithValue ? subcommandsOf(words, optionsWithValue) : [];
	// `bun run typecheck` says more than `bun run`.
	const shownSubcommands = program !== "docker" && ["run", "exec", "x"].includes(subcommands[0]) ? subcommands : subcommands.slice(0, 1);
	return `bash:${[program, ...shownSubcommands].join(" ")}`;
}
