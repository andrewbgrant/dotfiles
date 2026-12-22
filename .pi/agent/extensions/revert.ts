import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

/**
 * Writes the working tree, including untracked files, to a git tree without touching the real index.
 * `cp -p` keeps the index's timestamp; with a newer one, git misses same-size edits made in the same second.
 */
const snapshotScript = `cd "$(git rev-parse --show-toplevel)" || exit 1
index=$(git rev-parse --git-path index)
export GIT_INDEX_FILE="$index.pi-$$"
trap 'rm -f "$GIT_INDEX_FILE"' EXIT
cp -p "$index" "$GIT_INDEX_FILE" 2>/dev/null
git add -A 2>/dev/null && git write-tree`;
const branchScript = "git symbolic-ref -q HEAD || echo detached";

const diff = "git diff-tree -r --no-ext-diff --no-textconv --ignore-submodules";
const filesScript = `${diff} --name-only "$1" "$2"`;
// A patch rather than a checkout, so edits made since the last snapshot survive.
const revertScript = `cd "$(git rev-parse --show-toplevel)" && ${diff} -p --binary "$1" "$2" | git apply --whitespace=nowarn`;

type Snapshot = { tree: string; branch: string };

/** Offers to put files back when /tree moves to a point where they were different. */
export default function revertExtension(pi: ExtensionAPI): void {
  const run = (script: string, ...args: string[]) => pi.exec("sh", ["-c", script, "sh", ...args]);

  const currentBranch = async () => (await run(branchScript)).stdout.trim();

  function snapshotAt(ctx: ExtensionContext, leafId: string | null): Snapshot | undefined {
    if (!leafId) return undefined;
    const entry = ctx.sessionManager
      .getBranch(leafId)
      .findLast((entry) => entry.type === "custom" && entry.customType === "file-snapshot");
    return entry?.type === "custom" ? (entry.data as Snapshot) : undefined;
  }

  async function snapshot(ctx: ExtensionContext): Promise<void> {
    const { code, stdout } = await run(snapshotScript);
    const tree = stdout.trim();
    if (code !== 0) return;
    const branch = await currentBranch();
    const last = snapshotAt(ctx, ctx.sessionManager.getLeafId());
    if (tree !== last?.tree || branch !== last.branch) pi.appendEntry("file-snapshot", { tree, branch });
  }

  // Before the prompt is saved, so going back to that prompt finds the files as they were.
  pi.on("before_agent_start", (_event, ctx) => snapshot(ctx));
  pi.on("turn_end", async (event, ctx) => {
    if (event.toolResults.length > 0) await snapshot(ctx);
  });

  // /review and /end-review move through the tree too, without meaning to undo anything.
  let movedByReview = false;
  pi.on("session_before_tree", ({ preparation }, ctx) => {
    const entry = ctx.sessionManager
      .getBranch()
      .findLast((entry) => entry.type === "custom" && entry.customType === "review-session");
    const review = entry?.type === "custom" ? (entry.data as { active: boolean; originId?: string }) : undefined;
    movedByReview =
      preparation.label === "code-review" || (review?.active === true && review.originId === preparation.targetId);
  });

  pi.on("session_tree", async (event, ctx) => {
    if (movedByReview) return;
    const from = snapshotAt(ctx, event.oldLeafId);
    const to = snapshotAt(ctx, event.newLeafId);
    if (!ctx.hasUI || !from || !to || from.tree === to.tree) return;
    // Across a branch switch, reverting would write one branch's files onto another.
    if (from.branch !== to.branch || (await currentBranch()) !== to.branch) return;

    const files = (await run(filesScript, from.tree, to.tree)).stdout.trim().split("\n").filter(Boolean);
    if (files.length === 0) return;
    const shown = files.slice(0, 10).join("\n") + (files.length > 10 ? `\n…and ${files.length - 10} more` : "");
    const choice = await ctx.ui.select(`Files changed since this point:\n${shown}`, ["Keep changes", "Revert changes"]);
    // Kept files no longer match this point's snapshot, so record them here.
    if (choice !== "Revert changes") return snapshot(ctx);

    const { code, stderr } = await run(revertScript, from.tree, to.tree);
    // A dialog, because Pi redraws the chat after navigating and would wipe a notification.
    if (code !== 0) await ctx.ui.select(`Nothing was reverted:\n${stderr.trim()}`, ["OK"]);
  });
}
