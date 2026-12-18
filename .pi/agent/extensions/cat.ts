import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { sliceByColumn, stripTerminalSequences, TuiAltScreen, visibleWidth, type Component } from "@earendil-works/pi-tui";

/**
 * A cat that sits above the prompt, at the right: it plays with yarn while tools run, watches you type,
 * naps when nothing happens and purrs when clicked. It floats over the chat and, where text is in the way, shrinks to
 * its ears and face, then its face; `/pet` turns it off and on. In regular mode, which can't float anything, it takes three rows of its own.
 */

/** What the cat reacts to. Times are in milliseconds since the epoch, 0 for never. */
export type CatSignals = {
	isRunning: boolean;
	toolsRunning: number;
	lastTool: number;
	/** What it does while a tool runs, and since when. */
	work: CatMood;
	workSince: number;
	/** Whether the app waits for an answer or a permission. */
	isWaiting: boolean;
	lastKey: number;
	/** The last thing that happened; the cat falls asleep two minutes after it. */
	lastActive: number;
	/** A short reaction that wins over everything else until it ends. */
	reaction: { mood: CatMood; until: number };
};

export type CatMood = "idle" | "watch" | "think" | "play" | "happy" | "petted" | "startled" | "grumpy" | "sleep" | "wave" | "read" | "search" | "type";

export const catWidth = 14;
export const catTickMilliseconds = 250;
const sleepAfterMilliseconds = 120_000;

export function moodAt(signals: CatSignals, now: number): CatMood {
	if (now < signals.reaction.until) return signals.reaction.mood;
	if (signals.isWaiting) return "wave";
	if (signals.isRunning) {
		// Most tool calls end within one frame, so a game of yarn outlasts the call.
		return signals.toolsRunning > 0 || now - signals.lastTool < 3000 ? signals.work : "think";
	}
	if (now - signals.lastKey < 1500) return "watch";
	return now - signals.lastActive > sleepAfterMilliseconds ? "sleep" : "idle";
}

const ears = " /\\_/\\";
const sitting = (top: string, face: string, tail: string[], paws = " > ^ <") => [top, `${face} ${tail[0]}`, `${paws}_${tail[1]}`];

/** What the cat does while a tool runs. It keeps at one thing for a few seconds, however fast the calls go by. */
export function workFor(signals: CatSignals, tool: string, command: unknown, now: number): Pick<CatSignals, "work" | "workSince"> {
	if (now - signals.workSince < 5000) return { work: signals.work, workSince: signals.workSince };
	const program = typeof command === "string" ? command.trim().replace(/^cd \S+ && /, "").split(/\s/)[0]! : tool.toLowerCase();
	const work = /^(read|cat|head|tail|bat|webfetch)$/.test(program)
		? "read"
		: /^(grep|rg|glob|find|fd|ls|web_?search)$/.test(program)
			? "search"
			: /^(edit|multiedit|write|notebookedit)$/.test(program)
				? "type"
				: "play";
	return { work, workSince: now };
}

/** Bats the yarn away and watches it roll out and back, in 11 ticks. */
const rollYarn = (t: number) => {
	const distance = [0, 1, 2, 3, 4, 5, 5, 4, 3, 2, 1][t]!;
	const paws = distance === 0 ? " > ^ <--" : " > ^ <  ";
	return [ears, distance > 2 ? "(  o.o)" : "( o.o )", `${paws}${" ".repeat(distance)}@`];
};

/** Yawns and stretches, `t` ticks in. */
const yawn = (t: number, tail: string[]) =>
	t < 5 ? sitting(ears, "( -o- )", tail) : t < 13 ? [" /\\_/\\   _)", "( >.< )_/ |", "_/_/   |_|"] : sitting(ears, "( ^.^ )", tail);

/** What an idle cat does between rests, `t` ticks in; each act lasts 16 ticks. */
const acts: ((t: number, tail: string[]) => string[])[] = [
	// Makes biscuits, one long paw at a time.
	(t) => (t % 4 < 2 ? [ears, "( -.- )===o", " > ^ <=o"] : [ears, "( -.- )=o", " > ^ <===o"]),
	// Plays with yarn until it lands on its head.
	(t, tail) => (t < 11 ? rollYarn(t) : sitting(" /\\_/@", "( -_- )", tail)),
	// Looks around.
	(t, tail) => sitting(ears, t < 8 ? "(o.o  )" : "(  o.o)", tail),
	// Washes a cheek, then twitches an ear.
	(t, tail) => sitting(t === 12 || t === 14 ? " /\\_/|" : ears, t > 10 ? "( o.o )" : t % 2 ? '( -.-")' : "( -.- )", tail),
	yawn,
	// A butterfly lands on its ear and makes it sneeze.
	(t, tail) => {
		if (t >= 7 && t < 11) return sitting(" /\\_/*", "( °.° )", tail);
		if (t >= 11 && t < 13) return sitting(" /\\_/\\  *", "( >.< )", tail);
		const x = t < 7 ? 13 - t : t - 3;
		return sitting(x < catWidth ? ears.padEnd(x) + "*" : ears, "(  o.o)", tail);
	},
	// A mouse looks in from the right and thinks better of it.
	(t, tail) => {
		const [top, face, paws] = sitting(ears, t < 3 ? "( o.o )" : t < 9 ? "(  o.o)" : "(  O.O)", tail) as [string, string, string];
		const shown = Math.max(0, Math.min(t, 4, 13 - t));
		return [top, face, paws.padEnd(catWidth - shown) + "<:3~".slice(0, shown)];
	},
	// Tucks its paws in.
	(t) => [ears, t < 14 ? "( -.- )" : "( o.o )", `(_____)${Math.floor(t / 4) % 2 ? "~" : "-"}`],
];

/** Each rest starts at another act, so that short ones differ too. */
let firstAct = 0;

/** The cat's three rows, each `catWidth` wide, `age` ticks into a mood. */
export function catFrame(mood: CatMood, age: number): string[] {
	const blink = age % 24 === 23;
	const hour = new Date().getHours();
	const isNight = hour >= 22 || hour < 6;
	const swish = (ticks: number) => [[")", "_/"], ["|", "_|"], ["(", "_)"], ["|", "_|"]][Math.floor(age / ticks) % 4]!;
	const frame = (): string[] => {
		switch (mood) {
			case "idle": {
				if (age === 0) firstAct = Math.floor(Math.random() * acts.length);
				// Mostly sits still: one act after 30 seconds and another 50 seconds later, then it falls asleep.
				const t = (age % 200) - 120;
				const round = Math.floor(age / 200);
				if (t >= 0 && t < 16) return (isNight && round % 2 === 0 ? yawn : acts[(firstAct + round) % acts.length]!)(t, swish(8));
				return sitting(ears, blink ? "( -.- )" : "( o.o )", swish(8));
			}
			case "watch":
				// Kneads along with the typing.
				return sitting(ears, blink ? "(-.-  )" : "(o.o  )", swish(6), age % 8 < 4 ? " > ^ <" : " v ^ <");
			case "wave":
				// Raises a paw, waves twice, then holds it up for a while.
				return sitting(`${ears}  !`, [1, 3].includes(age % 24) ? "( o.o )_" : "( o.o )/", ["", "_"]);
			case "read":
				// Turns a page now and then.
				return [ears, age % 24 < 12 ? "(o.o  )" : "( o.o )", age % 24 === 23 ? " >[=/=]<" : " >[=|=]<"];
			case "search":
				// Looks through a magnifying glass.
				return sitting(ears, age % 24 < 12 ? "( o.(O)-" : "(o.(O) )-", ["", "_"]);
			case "type":
				return [ears, blink ? "( -.- )" : "( o.o )", [" >[:::]<", " v[:::]<", " >[:::]<", " >[:::]v"][Math.floor(age / 2) % 4]!];
			case "think": {
				const t = age % 240;
				// Chases its tail once a minute when it takes long.
				if (t >= 224) return sitting(ears, ["(o.o  )", "(     )", "(  o.o)", "( o.o )"][t % 4]!, swish(1));
				if (t >= 80 && t < 96) return sitting(`${ears}  ?`, "( o.O )", swish(6));
				return sitting(`${ears}  ${".".repeat(Math.floor(age / 4) % 4)}`, Math.floor(age / 16) % 2 ? "( °.° )" : "( o.o )", swish(6));
			}
			case "play": {
				const t = Math.floor(age / 2) % 22;
				if (t >= 11) {
					// Tosses the yarn up and catches it.
					const height = [0, 1, 2, 2, 2, 1, 0, 1, 2, 1, 0][t - 11]!;
					const rows = sitting(ears, height === 2 ? "( °o° )" : "(  o.o)", swish(6), height ? " > ^ <" : " > ^ /");
					return rows.map((row, i) => (i === 2 - height ? row.padEnd(11) + "@" : row));
				}
				return rollYarn(t);
			}
			case "happy":
				// Dances.
				return sitting(
					ears + (age % 4 < 2 ? "  ♪" : "    ♪"),
					["( ^.^ )", "(^.^  )", "( ^.^ )", "(  ^.^)"][Math.floor(age / 2) % 4]!,
					swish(1),
				);
			case "petted": {
				const [top, face, paws] = sitting(ears, "( ^.^ )", swish(2)) as [string, string, string];
				return age % 4 < 2 ? [top, `${face}  ♥`, paws] : [`${top}   ♥`, `${face} ♥`, paws];
			}
			case "startled":
				return sitting(`${ears} !`, "( O.O )", ["}", "_}"]);
			case "grumpy":
				return sitting(" \\,_,/", "( ¬_¬ )", swish(1));
			case "sleep": {
				const t = age % 240;
				const z = ["", "z", " zZ", "  zZz"][Math.floor(age / 8) % 4];
				// Wears a nightcap at night.
				if (isNight) return [` *~/\\   ${z}`, ` /\\=/\\${Math.floor(age / 12) % 2 ? "_-_" : "___"}`, "( -.- )__)"];
				// Dreams of a fish once a minute.
				const dream = t >= 228 ? " ".repeat(239 - t) + "<><" : `        ${z}`;
				return [dream, `${ears}${Math.floor(age / 12) % 2 ? "_-_" : "___"}`, "( -.- )__)"];
			}
		}
	};
	return frame().map((row) => row.padEnd(catWidth));
}

/** Splits a row so that toys, visitors, hearts, notes and z's can be drawn in another color; those are the odd parts. */
export function catParts(row: string): string[] {
	return row.split(/([♥♪@!?*]|<:3?~?|<><|[zZ]+)/);
}

type ScreenBox = { component: Component & { children?: Component[] }; rect: { y: number; height: number }; children: ScreenBox[] };
type ScreenLayout = { root: ScreenBox };
const unpatchedPaintKey = Symbol.for("cat.paintJumpLabel");
const unpatchedInputKey = Symbol.for("cat.handleViewportInput");
type PatchableScreen = {
	compositeScrollToEndIndicator(screen: string[], layout: ScreenLayout, width: number): string[];
	handleViewportInput(data: string): unknown;
	[unpatchedPaintKey]?: PatchableScreen["compositeScrollToEndIndicator"];
	[unpatchedInputKey]?: PatchableScreen["handleViewportInput"];
};

function findBoxOf(box: ScreenBox, component: Component): ScreenBox | undefined {
	if (box.component.children?.includes(component)) return box;
	for (const child of box.children) {
		const found = findBoxOf(child, component);
		if (found) return found;
	}
	return undefined;
}

/** Exists while the cat is turned off, so that `/pet` lasts across sessions. */
const hiddenMarker = join(getAgentDir(), "cat-hidden");

export default function (pi: ExtensionAPI) {
	let isHidden = false;
	const signals: CatSignals = {
		isRunning: false,
		toolsRunning: 0,
		lastTool: 0,
		work: "play",
		workSince: 0,
		isWaiting: false,
		lastKey: 0,
		lastActive: Date.now(),
		reaction: { mood: "idle", until: 0 },
	};

	function react(mood: CatMood, milliseconds: number): void {
		signals.lastActive = Date.now();
		signals.reaction = { mood, until: Date.now() + milliseconds };
	}

	// Pi's overlays turn off scrollbar dragging while one shows, so the cat is painted into each finished frame
	// instead, where Pi adds its "Jump to latest message" label. The patch is undone at shutdown.
	const screenPrototype = TuiAltScreen.prototype as unknown as PatchableScreen;
	const paintJumpLabel = (screenPrototype[unpatchedPaintKey] ??= screenPrototype.compositeScrollToEndIndicator);
	const handleInput = (screenPrototype[unpatchedInputKey] ??= screenPrototype.handleViewportInput);
	let widget: Component | undefined;
	let rows: string[] = [];
	let colorRow = (row: string) => row;
	/** Where the cat was last painted, from 0 at the top left; unset while it is hidden. */
	let paintedAt: { row: number; column: number; height: number } | undefined;

	function paintCat(screen: string[], layout: ScreenLayout, width: number): string[] {
		paintedAt = undefined;
		// Short of room, it shows only its ears and face, then only its face. A sleeping cat has a row of z's on top.
		const peeking = rows[0]?.includes("_") ? rows.slice(0, 2) : rows.slice(1);
		for (const size of [rows, peeking, peeking.slice(1)]) {
			const painted = paintRows(size, screen, layout, width);
			if (painted !== screen) return painted;
		}
		return screen;
	}

	function paintRows(rows: string[], screen: string[], layout: ScreenLayout, width: number): string[] {
		const box = rows.length && widget ? findBoxOf(layout.root, widget) : undefined;
		if (!box) return screen;
		const row = box.rect.y + box.rect.height - rows.length;
		const column = width - catWidth - 1;
		if (row < 0 || column < 0) return screen;
		const behind = screen.slice(row, row + rows.length);
		// Text, an image or a tinted background behind the cat wins.
		const isClear = behind.every((line) => {
			const cells = sliceByColumn(line, column, catWidth);
			return !/\x1b_G|\x1b\]1337/.test(line) && !stripTerminalSequences(cells).trim() && !/\x1b\[(?:\d+;)*48;/.test(cells);
		});
		if (!isClear) return screen;
		paintedAt = { row, column, height: rows.length };
		const painted = [...screen];
		behind.forEach((line, index) => {
			const left = sliceByColumn(line, 0, column);
			const gap = " ".repeat(column - visibleWidth(left));
			painted[row + index] = `${left}\x1b[0m${gap}${colorRow(rows[index]!)}${sliceByColumn(line, column + catWidth, 1)}`;
		});
		return painted;
	}

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		isHidden = existsSync(hiddenMarker);
		screenPrototype.compositeScrollToEndIndicator = function (screen, layout, width) {
			return paintCat(paintJumpLabel.call(this, screen, layout, width), layout, width);
		};
		// Pi keeps mouse input from extensions.
		screenPrototype.handleViewportInput = function (data) {
			const click = /^\x1b\[<0;(\d+);(\d+)m$/.exec(data);
			if (click && paintedAt) {
				const [x, y] = [Number(click[1]) - 1 - paintedAt.column, Number(click[2]) - 1 - paintedAt.row];
				if (x >= 0 && x < catWidth && y >= 0 && y < paintedAt.height) react("petted", 3000);
			}
			return handleInput.call(this, data);
		};
		ctx.ui.onTerminalInput((data) => {
			// Mouse and focus reports arrive here too.
			if (!/^\x1b\[(<|[IO]$)/.test(data)) signals.lastKey = signals.lastActive = Date.now();
			return undefined;
		});
		ctx.ui.setWidget("cat", (tui, theme) => {
			let mood: CatMood = "idle";
			let age = 0;
			colorRow = (row) => catParts(row).map((part, i) => theme.fg(i % 2 ? "warning" : "accent", part)).join("");
			const timer = setInterval(() => {
				const nextMood = moodAt(signals, Date.now());
				age = nextMood === mood ? age + 1 : 0;
				mood = nextMood;
				const nextRows = isHidden ? [] : catFrame(mood, age);
				if (nextRows.join() === rows.join()) return;
				rows = nextRows;
				tui.requestRender();
			}, catTickMilliseconds);
			timer.unref?.();

			// In fullscreen mode this has no rows and only marks where the prompt starts.
			widget = {
				render: (width) =>
					tui.mode === "fullscreen" || width <= catWidth
						? []
						: rows.map((row) => " ".repeat(width - catWidth - 1) + colorRow(row)),
				invalidate() {},
			};
			return Object.assign(widget, { dispose: () => clearInterval(timer) });
		});
	});
	pi.on("session_shutdown", () => {
		screenPrototype.compositeScrollToEndIndicator = paintJumpLabel;
		screenPrototype.handleViewportInput = handleInput;
	});
	pi.registerCommand("pet", {
		description: "Show or hide the cat",
		handler: async () => {
			isHidden = !isHidden;
			if (isHidden) writeFileSync(hiddenMarker, "");
			else rmSync(hiddenMarker, { force: true });
		},
	});

	pi.on("agent_start", () => {
		signals.isRunning = true;
		signals.toolsRunning = 0;
	});
	pi.on("tool_execution_start", (event) => {
		if (!event.parentToolCallId) signals.toolsRunning++;
		Object.assign(signals, workFor(signals, event.toolName, event.args?.command, Date.now()));
	});
	pi.on("ui_prompt_start", () => {
		signals.isWaiting = true;
	});
	pi.on("ui_prompt_end", () => {
		signals.isWaiting = false;
	});
	pi.on("tool_execution_end", (event) => {
		if (event.parentToolCallId) return;
		signals.toolsRunning--;
		signals.lastTool = Date.now();
		if (event.isError) react("startled", 1500);
	});
	pi.on("agent_settled", (event) => {
		signals.isRunning = false;
		react(event.aborted ? "grumpy" : "happy", 4000);
	});
}
