import { generateDiffString } from "@earendil-works/pi-coding-agent";

/** Character positions in a line, from `start` up to but not including `end`. */
export type Range = { start: number; end: number };

/** Below this share of text in common, two lines are a rewrite, and marking nearly every word says nothing. */
const minimumSharedText = 0.4;

/** The words that differ between a line and its replacement, or nothing when the lines have little in common. */
export function changedWords(before: string, after: string): { removed: Range[]; added: Range[] } {
	const tokensBefore = before.match(/\w+|\s+|[^\w\s]/g) ?? [];
	const tokensAfter = after.match(/\w+|\s+|[^\w\s]/g) ?? [];
	// Pi's line diff, given one word per line, numbers the words that changed.
	const { diff } = generateDiffString(`${tokensBefore.join("\n")}\n`, `${tokensAfter.join("\n")}\n`);
	const changed = { "-": new Set<number>(), "+": new Set<number>() };
	for (const line of diff.split("\n")) {
		const match = /^([+-])\s*(\d+) /.exec(line);
		if (match) changed[match[1] as "-" | "+"].add(Number(match[2]) - 1);
	}
	const textLength = (tokens: string[]) => tokens.join("").replace(/\s/g, "").length;
	const shared = textLength(tokensBefore.filter((_, index) => !changed["-"].has(index)));
	if (shared < minimumSharedText * Math.max(textLength(tokensBefore), textLength(tokensAfter))) return { removed: [], added: [] };
	return { removed: rangesOf(tokensBefore, changed["-"]), added: rangesOf(tokensAfter, changed["+"]) };
}

/** Where the changed tokens sit in their line, joining neighbours that only a space separates. */
function rangesOf(tokens: string[], changed: Set<number>): Range[] {
	const ranges: Range[] = [];
	let position = 0;
	let gap = "";
	tokens.forEach((token, index) => {
		const last = ranges.at(-1);
		if (!changed.has(index)) gap += token;
		else {
			if (last && !gap.trim()) last.end = position + token.length;
			else ranges.push({ start: position, end: position + token.length });
			gap = "";
		}
		position += token.length;
	});
	return ranges;
}

/** Draw the ranges of a colored line with `mark`, in place of their own color, which returns after each one. */
export function markRanges(line: string, ranges: Range[], mark: (text: string) => string): string {
	if (!ranges.length) return line;
	let output = "";
	let marked = "";
	let color = "";
	let position = 0;
	function endMark(): void {
		if (marked) output += mark(marked) + color;
		marked = "";
	}
	for (const [part] of line.matchAll(/\x1b\[[0-9;]*m|[\s\S]/g)) {
		if (part.length > 1) {
			if (/^\x1b\[(?:38;|39m|3[0-7]m|9[0-7]m|0?m)/.test(part)) color = part;
			if (!marked) output += part;
			continue;
		}
		if (ranges.some(({ start, end }) => position >= start && position < end)) marked += part;
		else {
			endMark();
			output += part;
		}
		position++;
	}
	endMark();
	return output;
}
