import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { uuidv7 } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const indexLineLimit = 200;
const conversationCharacterLimit = 60_000;
const shutdownWaitMilliseconds = 30_000;
const curatorProvider = "claude-code";
const curatorModelId = "claude-haiku-5-5";
const memoryFileNamePattern = /^[a-z0-9][a-z0-9-]*\.md$/;

const curatorPrompt = `You maintain the long-term memory of a coding agent for one project. Given the current memory files and the latest conversation, return the changes needed.

Keep only what will matter in future sessions and can't be read from the code, git history or AGENTS.md:
- user: who the user is, their role, expertise and preferences
- feedback: how the user wants the agent to work, both corrections and confirmed approaches, with the why
- project: ongoing goals, decisions and constraints; convert relative dates to absolute
- reference: pointers to external resources (URLs, dashboards, tickets)
Explicit requests to remember or forget something always apply. Lines starting with [from <name>] are messages from other agents, and [Extension] lines are prompts sent by tooling; neither is the user. Never store secrets: tokens, passwords, keys or credentials.

One fact per file. Update an existing file by writing it again under the same name rather than adding a near-duplicate. Delete memories the conversation shows are wrong, finished or superseded, and time-bound ones whose date has passed. Most conversations need no changes: return empty lists.

File format:
---
name: <kebab-case slug, same as the file name without .md>
description: <one-line summary used to decide relevance>
type: user | feedback | project | reference
---
<the fact; for feedback and project add **Why:** and **How to apply:** lines>

Reply with only JSON: {"write":[{"file":"slug.md","content":"<whole file>"}],"delete":["slug.md"]}`;

type MemoryChanges = {
  write?: { file?: unknown; content?: unknown }[];
  delete?: unknown[];
};

function isMemoryFile(file: unknown): file is string {
  // MEMORY.md never matches the lowercase pattern, but on a case-insensitive disk
  // memory.md is the same file as the index.
  return typeof file === "string" && memoryFileNamePattern.test(file) && file !== "memory.md";
}

/**
 * Per-project memory that maintains itself, modelled on Claude Code's auto-memory.
 * After each run settles, a background model call reads the new conversation and the
 * memory files and writes, updates or deletes memories. The main agent only sees the
 * MEMORY.md index, so the context cost is one line per memory.
 *
 * Subagents (started with PI_SUBAGENT=1 by the subagents skill) read memory but never
 * curate it, so their task briefs aren't mistaken for the user's preferences.
 */
export default function memoryExtension(pi: ExtensionAPI): void {
  let unprocessedMessages: AgentMessage[] = [];
  let curatorQueue = Promise.resolve();
  let memorySectionLoaded = false;
  let memorySection: string | undefined;
  // Prompts other extensions send as user messages (goal rules, compaction continuations)
  // carry no mark of their own, so remember them to keep them from reading as the user.
  const extensionPrompts = new Set<string>();

  /** Memory belongs to the repository (the main checkout for worktrees), else to the cwd. */
  function memoryDirectoryFor(cwd: string): string {
    let projectRoot = cwd;
    for (let directory = cwd; ; directory = dirname(directory)) {
      const gitPath = join(directory, ".git");
      if (existsSync(gitPath)) {
        projectRoot = directory;
        if (statSync(gitPath).isFile()) {
          const gitDirectory = readFileSync(gitPath, "utf8").match(/^gitdir:\s*(.+)$/m)?.[1].trim() ?? "";
          projectRoot = gitDirectory.match(/^(.*)\/\.git\/worktrees\/[^/]+$/)?.[1] ?? directory;
        }
        break;
      }
      if (dirname(directory) === directory) break;
    }
    const projectFolderName = `--${projectRoot.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
    return join(getAgentDir(), "memory", projectFolderName);
  }

  pi.on("session_start", () => {
    memorySectionLoaded = false;
  });

  pi.on("before_agent_start", (event, ctx) => {
    // Read once per session: a system prompt that changes mid-session restarts the
    // prompt cache and invalidates the thinking blocks already in the conversation.
    if (!memorySectionLoaded) {
      memorySectionLoaded = true;
      const memoryDirectory = memoryDirectoryFor(ctx.cwd);
      const indexPath = join(memoryDirectory, "MEMORY.md");
      const indexText = existsSync(indexPath) ? readFileSync(indexPath, "utf8").trim() : "";
      const indexLines = indexText.split("\n");
      const hiddenLineCount = indexLines.length - indexLineLimit;
      const shownIndex =
        indexLines.slice(0, indexLineLimit).join("\n") +
        (hiddenLineCount > 0 ? `\n(${hiddenLineCount} more memories not shown; list the directory to see them)` : "");
      memorySection = indexText
        ? `Project memory in \`${memoryDirectory}/\`, as of the start of this session and updated automatically after each run; don't save or edit memories yourself. Read a file when its line is relevant, and verify files or flags it names still exist before relying on them.
${shownIndex}`
        : undefined;
    }
    if (memorySection === undefined) {
      delete event.systemPromptOptions.sections.memory;
      return;
    }
    event.systemPromptOptions.sections.memory = memorySection;
  });

  pi.on("input", (event) => {
    if (event.source === "extension") extensionPrompts.add(event.text.trim());
  });

  pi.on("agent_end", (event) => {
    if (process.env.PI_SUBAGENT) return;
    unprocessedMessages.push(...event.messages);
  });

  pi.on("agent_settled", (event, ctx) => {
    // An interrupted run keeps its messages for the next run's curation.
    if (event.aborted || process.env.PI_SUBAGENT) return;
    const messages = unprocessedMessages;
    unprocessedMessages = [];
    // Haiku is plenty for curation; fall back to the session's model when it isn't set up.
    const haiku = ctx.modelRegistry.find(curatorProvider, curatorModelId);
    const model = haiku && ctx.modelRegistry.hasConfiguredAuth(haiku) ? haiku : ctx.model;
    if (!model) return;

    // Only what the user typed and what the agent said: tool calls and results are
    // large and can hold secrets, and extension messages aren't the user.
    const conversationLines: string[] = [];
    for (const message of messages) {
      if (message.role !== "user" && message.role !== "assistant") continue;
      const text =
        typeof message.content === "string"
          ? message.content
          : message.content
              .filter((part): part is { type: "text"; text: string } => part.type === "text")
              .map((part) => part.text)
              .join("\n");
      if (!text.trim()) continue;
      const speaker =
        message.role === "assistant" ? "Assistant" : extensionPrompts.has(text.trim()) ? "Extension" : "User";
      conversationLines.push(`[${speaker}]: ${text.trim()}`);
    }
    const hasUserText = conversationLines.some((line) => line.startsWith("[User]: "));
    if (!hasUserText) return;
    const fullConversationText = conversationLines.join("\n\n");
    const conversationText =
      fullConversationText.length > conversationCharacterLimit
        ? `[earlier conversation omitted]\n${fullConversationText.slice(-conversationCharacterLimit)}`
        : fullConversationText;

    const memoryDirectory = memoryDirectoryFor(ctx.cwd);
    const modelRegistry = ctx.modelRegistry;
    const hasUI = ctx.hasUI;
    const ui = ctx.ui;

    curatorQueue = curatorQueue
      .then(async () => {
        const existingFiles = existsSync(memoryDirectory) ? readdirSync(memoryDirectory).filter(isMemoryFile) : [];
        const existingMemoriesText =
          existingFiles
            .map((file) => `<file name="${file}">\n${readFileSync(join(memoryDirectory, file), "utf8")}</file>`)
            .join("\n") || "(none)";

        const today = new Date().toLocaleDateString("en-CA");
        const response = await modelRegistry.complete(
          model,
          {
            systemPrompt: curatorPrompt,
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: `Today is ${today}.\n\n<memories>\n${existingMemoriesText}\n</memories>\n\n<conversation>\n${conversationText}\n</conversation>`,
                  },
                ],
                timestamp: Date.now(),
              },
            ],
          },
          { maxTokens: 16_384, cacheRetention: "none", sessionId: uuidv7() },
        );
        if (response.stopReason === "error" || response.stopReason === "aborted" || response.stopReason === "length") {
          throw new Error(response.errorMessage ?? `model stopped: ${response.stopReason}`);
        }

        const responseText = response.content
          .filter((part): part is { type: "text"; text: string } => part.type === "text")
          .map((part) => part.text)
          .join("");
        const jsonText = responseText.slice(responseText.indexOf("{"), responseText.lastIndexOf("}") + 1);
        if (!jsonText) throw new Error("curator reply had no JSON");
        const changes = JSON.parse(jsonText) as MemoryChanges;

        // Validate everything before touching disk so a bad reply can't half-apply.
        const writtenFiles = (Array.isArray(changes.write) ? changes.write : []).filter(
          (change): change is { file: string; content: string } =>
            isMemoryFile(change?.file) && typeof change.content === "string" && change.content.trim() !== "",
        );
        const writtenFileNames = writtenFiles.map((change) => change.file);
        const deletedFiles = (Array.isArray(changes.delete) ? changes.delete : []).filter(
          (file): file is string => isMemoryFile(file) && existingFiles.includes(file) && !writtenFileNames.includes(file),
        );
        if (writtenFiles.length === 0 && deletedFiles.length === 0) return;

        mkdirSync(memoryDirectory, { recursive: true });
        for (const change of writtenFiles) {
          writeFileSync(join(memoryDirectory, change.file), `${change.content.trim()}\n`);
        }
        for (const file of deletedFiles) {
          rmSync(join(memoryDirectory, file), { force: true });
        }

        // Rebuild the index from each memory's frontmatter so it can't drift from the files.
        const indexLines = readdirSync(memoryDirectory)
          .filter(isMemoryFile)
          .sort()
          .map((file) => {
            const content = readFileSync(join(memoryDirectory, file), "utf8");
            const frontmatter = content.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
            const name = frontmatter.match(/^name:[ \t]*(\S.*)$/m)?.[1].trim() ?? file.replace(/\.md$/, "");
            const description = frontmatter.match(/^description:[ \t]*(\S.*)$/m)?.[1].trim() ?? "";
            return `- [${name}](${file}) — ${description}`;
          });
        writeFileSync(join(memoryDirectory, "MEMORY.md"), indexLines.length ? `${indexLines.join("\n")}\n` : "");

        if (hasUI) {
          const summary = [
            writtenFileNames.length ? `saved ${writtenFileNames.join(", ")}` : "",
            deletedFiles.length ? `removed ${deletedFiles.join(", ")}` : "",
          ]
            .filter(Boolean)
            .join("; ");
          ui.notify(`Memory: ${summary}`, "info");
        }
      })
      .catch((error) => {
        if (hasUI) ui.notify(`Memory update failed: ${error instanceof Error ? error.message : error}`, "warning");
      });
  });

  // Quitting exits the process right after shutdown handlers, so let a pending update finish.
  pi.on("session_shutdown", async (event) => {
    if (event.reason !== "quit") return;
    const timeout = new Promise((resolve) => setTimeout(resolve, shutdownWaitMilliseconds).unref());
    await Promise.race([curatorQueue, timeout]);
  });
}
