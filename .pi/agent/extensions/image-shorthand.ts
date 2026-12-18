import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Shows pasted image paths as `[Image #1]`, `[Image #2]`, … in the editor and in sent messages.
 * The model still receives the full paths: markers are expanded back when the message is submitted.
 */

/** An absolute, home-relative or ./-relative image path; terminals escape spaces in dropped paths as `\ `. */
const imagePathPattern = /(?<![\w/:.])(?:~|\.{1,2}(?=\/)|\/)(?:\\ |[^\s'"`])+?\.(?:png|jpe?g|gif|webp)(?![\w.])/gi;
const imageMarkerPattern = /\[Image #(\d+)\]/g;

/**
 * Pi builds a new extension instance for every session (/new, /resume, /reload), so this lives on
 * globalThis: numbers stay stable for the whole process, keeping recalled prompts pointing at the
 * right image, and the last editor hands its prompt history to the one that replaces it.
 */
type ProcessState = { imageNumbers: Map<string, number>; lastEditor?: { history: string[] } };
const processStateKey = Symbol.for("image-shorthand.state");

export default function (pi: ExtensionAPI) {
	const processState = ((globalThis as Record<symbol, ProcessState>)[processStateKey] ??= { imageNumbers: new Map() });
	const imageNumbers = processState.imageNumbers;

	function shortenImagePaths(text: string): string {
		return text.replace(imagePathPattern, (path) => {
			let number = imageNumbers.get(path);
			if (number === undefined) {
				number = imageNumbers.size + 1;
				imageNumbers.set(path, number);
			}
			return `[Image #${number}]`;
		});
	}

	/** Shell commands (`!`) and slash commands skip the input event that expands markers, so they keep real paths. */
	function isCommand(text: string): boolean {
		// A message that starts with an image path also starts with "/", but isn't a command.
		return /^\s*!/.test(text) || (/^\s*\//.test(text) && !/^\s*\S+\.(?:png|jpe?g|gif|webp)\b/i.test(text));
	}

	// @ts-expect-error pi-tui declares handlePaste private; bracketed pastes (such as Rex's image paste) arrive there.
	class ImageShorthandEditor extends CustomEditor {
		handlePaste(pastedText: string): void {
			const text = isCommand(this.getText()) ? pastedText : shortenImagePaths(pastedText);
			// @ts-expect-error see above
			super.handlePaste(text);
		}

		/** Pi's own Ctrl+V image and file paste. */
		insertTextAtCursor(text: string): void {
			super.insertTextAtCursor(isCommand(this.getText()) ? text : shortenImagePaths(text));
		}

		/** Restored drafts and dequeued messages arrive with their paths expanded. */
		setText(text: string): void {
			super.setText(isCommand(text) ? text : shortenImagePaths(text));
		}

		/** Sent messages are recorded with full paths; recall them with markers. */
		addToHistory(text: string): void {
			super.addToHistory(isCommand(text) ? text : shortenImagePaths(text));
		}
	}

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			const editor = new ImageShorthandEditor(tui, theme, keybindings);
			// Pi's own editor keeps prompt history across /new; history is newest first, so re-add oldest first.
			for (const prompt of [...(processState.lastEditor?.history ?? [])].reverse()) editor.addToHistory(prompt);
			processState.lastEditor = editor as unknown as { history: string[] };
			return editor;
		});
	});

	pi.on("input", (event) => {
		if (!event.text.includes("[Image #")) return { action: "continue" };
		const pathsByNumber = new Map([...imageNumbers].map(([path, number]) => [number, path]));
		const text = event.text.replace(imageMarkerPattern, (marker, number) => pathsByNumber.get(Number(number)) ?? marker);
		return { action: "transform", text };
	});

	pi.registerMarkdownTransformer((markdown) => shortenImagePaths(markdown), { messageTypes: ["user"] });
}
