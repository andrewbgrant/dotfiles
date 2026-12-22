import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const run = promisify(execFile);
const gitRefreshMilliseconds = 30_000;
/** GitHub is asked about the PR on every fourth refresh, plus after each run and branch switch. */
const pullRequestRefreshEvery = 4;

type GitState = {
	project: string;
	branch?: string;
	ahead: number;
	behind: number;
	changedFiles: number;
	addedLines: number;
	removedLines: number;
};

type PullRequestState = {
	number: number;
	url: string;
	state: "open" | "draft" | "merged" | "closed";
	checks?: "passing" | "failing" | "pending";
	review?: "approved" | "changes requested" | "review needed";
};

/** Tokens per second for the latest reply; the prompt rate is only known when the server reports it. */
type Speed = { prompt?: number; output?: number };

/** Below these sizes a rate measures request overhead or buffering, so the previous reading stays. */
const minimumPromptTokens = 200;
const minimumOutputTokens = 10;
const minimumOutputMilliseconds = 500;

type CheckRollupItem = { status?: string; conclusion?: string; state?: string };

/**
 * A two-line footer in the style of Claude Code's:
 *   main ↑2 ~3 +40 -12  prompt 464 · 51 tok/s  opus-5.5
 *   12% of 1M context · PR #74 open · checks ✓ · approved
 * Git state refreshes every 30 seconds and after each run; the PR comes from `gh`.
 */
export default function footer(pi: ExtensionAPI): void {
	let git: GitState | undefined;
	let pullRequest: PullRequestState | undefined;
	let refreshCount = 0;
	let refreshing = false;
	/** A refresh asked for while one runs; the PR flag sticks if any request wanted it. */
	let queuedRefresh: { ctx: ExtensionContext; includePullRequest: boolean } | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let requestRender = () => {};
	let speed: Speed = {};
	/** Rates the server sent with the reply being streamed, as oMLX does in its usage. */
	let reportedSpeed: Speed = {};
	let firstOutputAt: number | undefined;

	async function refresh(ctx: ExtensionContext, includePullRequest: boolean): Promise<void> {
		if (refreshing) {
			queuedRefresh = { ctx, includePullRequest: includePullRequest || (queuedRefresh?.includePullRequest ?? false) };
			return;
		}
		refreshing = true;
		try {
			const cwd = ctx.cwd;
			const status = await run("git", ["status", "--porcelain=v2", "--branch"], { cwd, timeout: 5000 }).catch(() => undefined);
			if (!status) {
				git = undefined;
				pullRequest = undefined;
				return;
			}
			const root = await run("git", ["rev-parse", "--show-toplevel"], { cwd, timeout: 5000 });
			const nextGit: GitState = {
				project: basename(root.stdout.trim()),
				ahead: 0,
				behind: 0,
				changedFiles: 0,
				addedLines: 0,
				removedLines: 0,
			};
			for (const line of status.stdout.split("\n")) {
				if (line.startsWith("# branch.head ")) {
					const head = line.slice("# branch.head ".length);
					nextGit.branch = head === "(detached)" ? undefined : head;
				} else if (line.startsWith("# branch.ab ")) {
					const [ahead, behind] = line.slice("# branch.ab ".length).split(" ");
					nextGit.ahead = Number(ahead.replace("+", ""));
					nextGit.behind = Number(behind.replace("-", ""));
				} else if (/^[12u?] /.test(line)) {
					nextGit.changedFiles++;
				}
			}
			// Line counts for tracked changes, staged or not; fails harmlessly before the first commit.
			const shortstat = await run("git", ["diff", "--shortstat", "HEAD"], { cwd, timeout: 5000 }).catch(() => undefined);
			nextGit.addedLines = Number(shortstat?.stdout.match(/(\d+) insertion/)?.[1] ?? 0);
			nextGit.removedLines = Number(shortstat?.stdout.match(/(\d+) deletion/)?.[1] ?? 0);
			const branchChanged = nextGit.branch !== git?.branch;
			git = nextGit;

			if (includePullRequest || branchChanged) {
				const view = await run(
					"gh",
					["pr", "view", "--json", "number,url,state,isDraft,reviewDecision,statusCheckRollup"],
					{ cwd, timeout: 10_000 },
				).catch(() => undefined);
				let data: {
					number: number;
					url: string;
					state: string;
					isDraft: boolean;
					reviewDecision: string;
					statusCheckRollup: CheckRollupItem[] | null;
				} | undefined;
				try {
					data = view ? JSON.parse(view.stdout) : undefined;
				} catch {
					data = undefined;
				}
				if (!data) {
					pullRequest = undefined;
				} else {
					const checks = data.statusCheckRollup ?? [];
					// Check runs report status and conclusion; commit statuses report state.
					const outcomes = checks.map((check) => (check.conclusion || check.state || check.status || "").toUpperCase());
					const failing = outcomes.some((outcome) => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED"].includes(outcome));
					const pending = outcomes.some((outcome) => ["", "PENDING", "QUEUED", "IN_PROGRESS", "EXPECTED", "WAITING"].includes(outcome));
					const state = data.state === "MERGED" ? "merged" : data.state === "CLOSED" ? "closed" : data.isDraft ? "draft" : "open";
					pullRequest = {
						number: data.number,
						url: data.url,
						state,
						checks: checks.length === 0 ? undefined : failing ? "failing" : pending ? "pending" : "passing",
						review:
							data.reviewDecision === "APPROVED"
								? "approved"
								: data.reviewDecision === "CHANGES_REQUESTED"
									? "changes requested"
									: data.reviewDecision === "REVIEW_REQUIRED"
										? "review needed"
										: undefined,
					};
				}
			}
		} finally {
			refreshing = false;
			requestRender();
			const next = queuedRefresh;
			queuedRefresh = undefined;
			if (next) void refresh(next.ctx, next.includePullRequest).catch(() => {});
		}
	}

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		refreshCount = 0;
		speed = {};
		void refresh(ctx, true);
		timer = setInterval(() => {
			refreshCount++;
			void refresh(ctx, refreshCount % pullRequestRefreshEvery === 0);
		}, gitRefreshMilliseconds);
		timer.unref?.();

		ctx.ui.setFooter((tui, theme, footerData) => {
			requestRender = () => tui.requestRender();
			// Pi watches HEAD, so a branch switch refreshes straight away.
			const stopWatchingBranch = footerData.onBranchChange(() => void refresh(ctx, true));

			function spread(left: string, right: string, width: number): string {
				const gap = width - visibleWidth(left) - visibleWidth(right);
				if (gap >= 2) return left + " ".repeat(gap) + right;
				return truncateToWidth(left, width, theme.fg("dim", "…"));
			}

			return {
				render(width: number): string[] {
					const padding = " ";
					const innerWidth = Math.max(1, width - padding.length * 2);

					// Line one: where you are and what's changed, then the model.
					const project = git?.project ?? basename(ctx.cwd);
					const branch = git?.branch ?? footerData.getGitBranch() ?? undefined;
					const sessionName = ctx.sessionManager.getSessionName();
					// The folder only stands in where there's no branch to show.
					const gitParts = branch ? [] : [theme.fg("accent", project)];
					if (branch) {
						let branchText = theme.fg("customMessageLabel", branch);
						if (git?.ahead) branchText += theme.fg("borderAccent", ` ↑${git.ahead}`);
						if (git?.behind) branchText += theme.fg("borderAccent", ` ↓${git.behind}`);
						if (git?.changedFiles) branchText += theme.fg("warning", ` ~${git.changedFiles}`);
						if (git?.addedLines) branchText += theme.fg("success", ` +${git.addedLines}`);
						if (git?.removedLines) branchText += theme.fg("error", ` -${git.removedLines}`);
						gitParts.push(branchText);
					}
					if (sessionName) gitParts.push(theme.fg("muted", sessionName));
					// `claude-opus-5-5` reads as `opus-5.5`.
					const modelName = ctx.model?.id.replace(/^claude-/, "").replace(/-(\d+)-(\d{1,2})(?!\d)/, "-$1.$2");
					// Claude runs on the subscription (claude-code) or on paid API credits (anthropic); see /claude-billing.
					const billing = ctx.model?.provider === "anthropic" ? theme.fg("warning", " · api") : "";
					const model = theme.fg("muted", modelName ?? "no model") + billing;
					const formatRate = (rate: number) => (rate >= 1000 ? `${(rate / 1000).toFixed(1)}k` : rate.toFixed(0));
					const speedParts = [
						...(speed.prompt ? [`prompt ${formatRate(speed.prompt)}`] : []),
						...(speed.output ? [formatRate(speed.output)] : []),
					];
					const speedText = speedParts.length ? theme.fg("dim", `${speedParts.join(" · ")} tok/s`) + "  " : "";
					const location = gitParts.join("  ");
					// On a narrow terminal the speed goes before the model does.
					const speedFits = visibleWidth(location) + visibleWidth(speedText + model) + 2 <= innerWidth;
					const lineOne = spread(location, speedFits ? speedText + model : model, innerWidth);

					// Line two: context use, the PR, and other extensions' statuses.
					const usage = ctx.getContextUsage();
					const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
					const window =
						contextWindow >= 1_000_000 ? `${+(contextWindow / 1_000_000).toFixed(1)}M` : `${Math.round(contextWindow / 1000)}k`;
					const percent = usage?.percent;
					const percentText = percent === null || percent === undefined ? "?" : `${percent.toFixed(0)}%`;
					const contextColor = (percent ?? 0) > 90 ? "error" : (percent ?? 0) > 70 ? "warning" : "dim";
					const lineTwoParts = [
						theme.fg(contextColor, `${percentText} of ${window} context`),
					];
					if (pullRequest) {
						const label = `PR #${pullRequest.number}`;
						const linked = getCapabilities().hyperlinks ? hyperlink(label, pullRequest.url) : label;
						let pullRequestText = theme.underline(theme.fg("mdLink", linked));
						const stateColor = pullRequest.state === "merged" ? "customMessageLabel" : pullRequest.state === "closed" ? "error" : "muted";
						pullRequestText += theme.fg(stateColor, ` ${pullRequest.state}`);
						if (pullRequest.checks === "passing") pullRequestText += theme.fg("success", " ✓ checks");
						if (pullRequest.checks === "failing") pullRequestText += theme.fg("error", " ✗ checks");
						if (pullRequest.checks === "pending") pullRequestText += theme.fg("warning", " … checks");
						if (pullRequest.review) {
							const reviewColor = pullRequest.review === "approved" ? "success" : pullRequest.review === "changes requested" ? "error" : "muted";
							pullRequestText += theme.fg("dim", " · ") + theme.fg(reviewColor, pullRequest.review);
						}
						lineTwoParts.push(pullRequestText);
					}
					for (const [, status] of [...footerData.getExtensionStatuses()].sort(([a], [b]) => a.localeCompare(b))) {
						lineTwoParts.push(status.replace(/\s+/g, " ").trim());
					}
					const lineTwo = truncateToWidth(lineTwoParts.join(theme.fg("dim", " · ")), innerWidth, theme.fg("dim", "…"));
					return [padding + lineOne, padding + lineTwo];
				},
				invalidate() {},
				dispose() {
					stopWatchingBranch();
					requestRender = () => {};
				},
			};
		});
	});

	pi.on("turn_start", () => {
		reportedSpeed = {};
		firstOutputAt = undefined;
	});

	pi.on("provider_stream_event", (event) => {
		const data = event.data as {
			usage?: {
				prompt_tokens?: number;
				prompt_tokens_details?: { cached_tokens?: number };
				prompt_tokens_per_second?: number;
				generation_tokens_per_second?: number;
			};
			/** Splash reports llama-server-style timings on the final chunk. */
			timings?: { prompt_n?: number; cache_n?: number; prompt_per_second?: number; predicted_per_second?: number };
		} | null;
		const timings = data?.timings;
		if (timings) {
			const processedTokens = (timings.prompt_n ?? 0) - (timings.cache_n ?? 0);
			reportedSpeed = {
				prompt: processedTokens >= minimumPromptTokens ? timings.prompt_per_second || undefined : undefined,
				output: timings.predicted_per_second || undefined,
			};
			return;
		}
		const usage = data?.usage;
		// Splash's usage chunk follows its timings and carries no rates, so it must not clear them.
		if (!usage || (usage.prompt_tokens_per_second === undefined && usage.generation_tokens_per_second === undefined)) return;
		// The server's prompt rate leaves out cached tokens, so a mostly cached prompt says little about speed.
		const processedTokens = (usage.prompt_tokens ?? 0) - (usage.prompt_tokens_details?.cached_tokens ?? 0);
		reportedSpeed = {
			prompt: processedTokens >= minimumPromptTokens ? usage.prompt_tokens_per_second : undefined,
			output: usage.generation_tokens_per_second,
		};
	});

	pi.on("message_update", () => {
		firstOutputAt ??= Date.now();
	});

	pi.on("message_end", (event) => {
		const message = event.message;
		if (message.role !== "assistant" || message.stopReason === "aborted" || message.stopReason === "error") return;
		const elapsed = firstOutputAt === undefined ? 0 : Date.now() - firstOutputAt;
		const measured = elapsed >= minimumOutputMilliseconds ? message.usage.output / (elapsed / 1000) : undefined;
		const output = message.usage.output >= minimumOutputTokens ? (reportedSpeed.output ?? measured) : undefined;
		speed = { prompt: reportedSpeed.prompt ?? speed.prompt, output: output ?? speed.output };
		requestRender();
	});

	pi.on("model_select", () => {
		speed = {};
		requestRender();
	});

	pi.on("agent_settled", (_event, ctx) => {
		if (ctx.mode === "tui") void refresh(ctx, true);
	});

	pi.on("session_shutdown", () => {
		clearInterval(timer);
		timer = undefined;
		queuedRefresh = undefined;
	});
}
