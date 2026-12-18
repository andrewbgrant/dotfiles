import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type GoalState = {
  objective: string;
  status: "active" | "completed" | "blocked" | "stopped";
  reason?: string;
};

/** A goal that never calls goal_finish would otherwise continue, and cost, without end. */
const maximumContinuations = 50;

export default function goalExtension(pi: ExtensionAPI): void {
  let goal: GoalState | undefined;
  let continuationCount = 0;

  // Sent with the goal and restated at each continuation, so it survives compaction
  // without editing earlier turns (which would invalidate replayed thinking blocks).
  const goalRules = `Keep making concrete progress toward this goal. Do not stop merely to recap or propose the next step.
Respect user constraints, approval requirements, and safety rules. A goal is not permission to bypass them.
Verify the outcome before calling goal_finish with status completed and evidence.
If you need user input, permission, or an unavailable resource, call goal_finish with status blocked and explain exactly what is needed.
After goal_finish, give a concise final report. Do not call it merely because one intermediate step is done.`;

  function updateUI(ctx: ExtensionContext): void {
    if (!ctx.hasUI) return;
    ctx.ui.setStatus("goal", goal ? `goal: ${goal.status}` : undefined);
    ctx.ui.setWidget("goal", goal ? [`Goal (${goal.status}): ${goal.objective}`] : undefined);
  }

  function save(ctx: ExtensionContext): void {
    pi.appendEntry("goal-state", goal);
    updateUI(ctx);
  }

  function restore(ctx: ExtensionContext): void {
    goal = undefined;
    continuationCount = 0;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "custom" && entry.customType === "goal-state") {
        goal = entry.data as GoalState | undefined;
      }
    }
    updateUI(ctx);
  }

  pi.on("session_start", (_event, ctx) => {
    restore(ctx);
    // A goal saved as active was cut off by a quit, crash or reload. Resuming it on the next
    // unrelated message would be a surprise, so it waits to be set again.
    if (goal?.status === "active") {
      goal = { ...goal, status: "stopped", reason: "Interrupted when Pi last closed. Set the goal again to resume." };
      // Saved, so /tree reading the branch again doesn't bring the goal back.
      save(ctx);
    }
  });
  pi.on("session_tree", (_event, ctx) => restore(ctx));

  pi.registerCommand("goal", {
    description:
      "Work toward a goal until completed or blocked: /goal <objective>, /goal, /goal stop",
    handler: async (args, ctx) => {
      const objective = args.trim();
      if (!objective) {
        ctx.ui.notify(
          goal
            ? `Goal (${goal.status}): ${goal.objective}${goal.reason ? `\n${goal.reason}` : ""}`
            : "No goal set. Usage: /goal <objective>",
          "info",
        );
        return;
      }
      if (objective === "stop") {
        if (goal?.status !== "active") {
          ctx.ui.notify("No active goal to stop.", "info");
          return;
        }
        goal = { ...goal, status: "stopped", reason: "Stopped by user." };
        save(ctx);
        ctx.abort();
        return;
      }
      if (!ctx.isIdle()) {
        ctx.ui.notify("Stop the current run before setting a new goal.", "warning");
        return;
      }
      goal = { objective, status: "active" };
      continuationCount = 0;
      save(ctx);
      pi.sendUserMessage(`Work toward this goal: ${objective}\n\n${goalRules}`);
    },
  });

  pi.registerTool({
    name: "goal_finish",
    label: "Finish goal",
    exposure: "model-only",
    description:
      "End the active goal as completed or blocked, with verification evidence or the blocker requiring user input.",
    parameters: Type.Object({
      status: Type.Union([Type.Literal("completed"), Type.Literal("blocked")]),
      reason: Type.String({ minLength: 1 }),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (goal?.status !== "active") throw new Error("No active goal.");
      goal = { ...goal, status: params.status, reason: params.reason };
      save(ctx);
      return {
        content: [{ type: "text", text: `Goal ${goal.status}: ${goal.reason}` }],
        details: { ...goal },
      };
    },
  });

  // Pi skips the pre-settlement boundary when a run is cancelled.
  pi.on("agent_settled", (event, ctx) => {
    if (!event.aborted || goal?.status !== "active") return;
    goal = {
      ...goal,
      status: "stopped",
      reason: "Run stopped (aborted). Set the goal again to resume.",
    };
    save(ctx);
  });

  pi.on("agent_before_settle", (event, ctx) => {
    if (goal?.status !== "active") return;
    if (event.outcome !== "completed") {
      goal = {
        ...goal,
        status: "stopped",
        reason: `Run stopped (${event.outcome}). Set the goal again to resume.`,
      };
      save(ctx);
      return;
    }
    if (event.continue || event.context.pendingMessages.length > 0) return;
    if (continuationCount >= maximumContinuations) {
      goal = {
        ...goal,
        status: "stopped",
        reason: `Stopped after ${maximumContinuations} continuations without goal_finish. Set the goal again to keep going.`,
      };
      save(ctx);
      return;
    }
    continuationCount++;
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message" as const,
          customType: "goal-continuation",
          content: `Active goal: ${JSON.stringify(goal.objective)}\n${goalRules}`,
          display: false,
        },
      ],
      continue: true,
    };
  });
}
