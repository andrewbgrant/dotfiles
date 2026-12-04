import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

interface GoalState {
  objective: string;
  status: "active" | "completed" | "blocked" | "stopped";
  reason?: string;
}

export default function goalExtension(pi: ExtensionAPI): void {
  let goal: GoalState | undefined;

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
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "custom" && entry.customType === "goal-state") {
        goal = entry.data as GoalState | undefined;
      }
    }
    updateUI(ctx);
  }

  pi.on("session_start", (_event, ctx) => restore(ctx));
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
        if (goal?.status === "active") {
          goal = { ...goal, status: "stopped", reason: "Stopped by user." };
          save(ctx);
          ctx.abort();
        }
        return;
      }
      if (!ctx.isIdle()) {
        ctx.ui.notify("Stop the current run before setting a new goal.", "warning");
        return;
      }
      goal = { objective, status: "active" };
      save(ctx);
      pi.sendUserMessage(`Work toward this goal: ${objective}`);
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

  pi.on("context", (event) => {
    // Inject current state rather than relying on instructions retained by compaction.
    const messages = event.messages.filter(
      (message) =>
        !(
          message.role === "custom" &&
          (message.customType === "goal-context" ||
            (message.customType === "goal-continuation" && goal?.status !== "active"))
        ),
    );
    if (goal?.status === "active") {
      messages.push({
        role: "custom",
        customType: "goal-context",
        content: `Active goal: ${JSON.stringify(goal.objective)}
Keep making concrete progress toward this goal. Do not stop merely to recap or propose the next step.
Respect user constraints, approval requirements, and safety rules. A goal is not permission to bypass them.
Verify the outcome before calling goal_finish with status completed and evidence.
If you need user input, permission, or an unavailable resource, call goal_finish with status blocked and explain exactly what is needed.
After goal_finish, give a concise final report. Do not call it merely because one intermediate step is done.`,
        display: false,
        timestamp: Date.now(),
      });
    }
    return { messages };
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
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message" as const,
          customType: "goal-continuation",
          content:
            "Continue making concrete progress toward the active goal. If it is verified complete or requires user input, report that through goal_finish instead.",
          display: false,
        },
      ],
      continue: true,
    };
  });
}
