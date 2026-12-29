import { type ChildProcess, spawn } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Keeps macOS from idle-sleeping while the agent is working.
export default function (pi: ExtensionAPI) {
  let caffeinate: ChildProcess | undefined;

  const stop = () => {
    caffeinate?.kill();
    caffeinate = undefined;
  };

  pi.on("agent_start", () => {
    if (caffeinate) return;
    // -w exits with pi, so a crash can't leave the Mac awake.
    caffeinate = spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
    caffeinate.on("error", () => {});
    caffeinate.unref();
  });
  pi.on("agent_settled", stop);
  pi.on("session_shutdown", stop);
}
