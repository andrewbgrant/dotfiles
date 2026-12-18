import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const defaultTimeoutSeconds = 300;

// Pi's bash has no default timeout, so a hung command blocks the session until it is aborted.
export default function (pi: ExtensionAPI) {
  pi.on("tool_call", (event) => {
    if (event.toolName === "bash") event.input.timeout ??= defaultTimeoutSeconds;
  });
}
