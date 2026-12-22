import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { uuidv7 } from "@earendil-works/pi-ai";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MouseRegion, Text } from "@earendil-works/pi-tui";
import { homedir } from "node:os";

const indexLineLimit = 200;
const conversationCharacterLimit = 60_000;
const shutdownWaitMilliseconds = 30_000;
/** A hung curator request would otherwise hold up every later update and the wait at quit. */
const curatorTimeoutMilliseconds = 180_000;
const curatorProvider = "claude-code";
const curatorModelId = "claude-haiku-5-5";
const memoryFileNamePattern = /^[a-z0-9][a-z0-9-]*\.md$/;

const curatorPrompt = `You maintain the long-term memory of a coding agent for one project. Given the current memory files and the latest conversation, return the changes needed.

Save something only when the user stated it or decided it, it would change how a future session works, and it can't be read from the code, git history, docs or AGENTS.md:
- user: who the user is, their role, expertise and preferences
- feedback: how the user wants the agent to work, both corrections and confirmed approaches, with the why
- project: decisions and constraints that outlive this conversation, such as a deploy order or a deadline; give dates as absolute dates
- reference: pointers to external resources (URLs, dashboards, tickets)

Never save:
- what the code does or how a feature behaves; the code is the record, and a note about it goes stale
- branch, commit, PR or task status, progress, what was finished, or lists of open suggestions
- how a skill, command or tool works; its own instructions say that
- paths to reports or scratch files, or anything that only matters to this conversation
Explicit requests to remember or forget something always apply. [Extension] lines are prompts sent by tooling, not the user. Never store secrets: tokens, passwords, keys or credentials.

One fact per file, short: a description under 100 characters and a body of a few sentences, with only the detail a future session needs to act on it. Update an existing file by writing it again under the same name rather than adding a near-duplicate. Delete memories the conversation shows are wrong, finished or superseded, time-bound ones whose date has passed, and any that break the rules above when you see them. Most conversations need no changes: return empty lists.

File format:
---
name: <kebab-case slug, same as the file name without .md>
description: <one-line summary used to decide relevance>
type: user | feedback | project | reference
---
<the fact; for feedback and project add **Why:** and **How to apply:** lines>

Reply with only JSON: {"write":[{"file":"slug.md","content":"<whole file>"}],"delete":["slug.md"]}`;

/** What one curation changed, saved in the session so the transcript can show it. */
type MemoryUpdate = {
  directory: string;
  /** `updated` is true when the file existed before this curation. */
  saved: { file: string; description: string; content: string; updated: boolean }[];
  removed: string[];
};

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
 * Subagents (started with PI_SUBAGENT=1 by the subagents extension) read memory but never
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
          // Git can write the path relative to the worktree (worktree.useRelativePaths).
          projectRoot = resolve(directory, gitDirectory).match(/^(.*)\/\.git\/worktrees\/[^/]+$/)?.[1] ?? directory;
        }
        break;
      }
      if (dirname(directory) === directory) break;
    }
    const projectFolderName = `--${projectRoot.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
    return join(getAgentDir(), "memory", projectFolderName);
  }

  function readMemories(memoryDirectory: string) {
    return readdirSync(memoryDirectory)
      .filter(isMemoryFile)
      .sort()
      .map((file) => {
        const content = readFileSync(join(memoryDirectory, file), "utf8");
        const frontmatter = content.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
        const name = frontmatter.match(/^name:[ \t]*(\S.*)$/m)?.[1].trim() ?? file.replace(/\.md$/, "");
        const description = frontmatter.match(/^description:[ \t]*(\S.*)$/m)?.[1].trim() ?? "";
        return { file, name, description, content };
      });
  }

  /** Rebuilds the index from each memory's frontmatter so it can't drift from the files. */
  function rebuildIndex(memoryDirectory: string) {
    const memories = readMemories(memoryDirectory);
    const indexLines = memories.map((memory) => `- [${memory.name}](${memory.file}) — ${memory.description}`);
    writeFileSync(join(memoryDirectory, "MEMORY.md"), indexLines.length ? `${indexLines.join("\n")}\n` : "");
    return memories;
  }

  pi.registerCommand("memory", {
    description: "Edit one of this project's memories in your editor; save it empty to delete it",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") return;
      const memoryDirectory = memoryDirectoryFor(ctx.cwd);
      const memories = existsSync(memoryDirectory) ? readMemories(memoryDirectory) : [];
      if (memories.length === 0) {
        ctx.ui.notify("No memories for this project yet.", "info");
        return;
      }
      const titles = memories.map((memory) => `${memory.name} — ${memory.description}`);
      const picked = titles.length === 1 ? titles[0] : await ctx.ui.select("Edit memory:", titles);
      if (!picked) return;
      const path = join(memoryDirectory, memories[titles.indexOf(picked)].file);
      const editor = process.env.VISUAL || process.env.EDITOR || "nano";
      await ctx.ui.custom<void>((tui, _theme, _keybindings, done) => {
        // The editor takes over the terminal; running it async keeps the agent going behind it.
        tui.stop();
        spawn("sh", ["-c", `${editor} "$1"`, "sh", path], { stdio: "inherit", cwd: memoryDirectory }).on("close", () => {
          tui.start();
          tui.requestRender(true);
          done();
        });
        return { render: () => [], invalidate() {} };
      });
      if (existsSync(path) && !readFileSync(path, "utf8").trim()) rmSync(path);
      rebuildIndex(memoryDirectory);
    },
  });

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
    // Haiku is plenty for curating a Claude session. Any other session, such as one on a local model,
    // uses its own model, so its conversation isn't sent to Anthropic.
    const isClaudeSession = ctx.model?.provider === "claude-code" || ctx.model?.provider === "anthropic";
    const haiku = isClaudeSession ? ctx.modelRegistry.find(curatorProvider, curatorModelId) : undefined;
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
          { maxTokens: 16_384, cacheRetention: "none", sessionId: uuidv7(), signal: AbortSignal.timeout(curatorTimeoutMilliseconds) },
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

        const memories = rebuildIndex(memoryDirectory);

        // A transcript entry rather than a notification, so the change stays visible with its path and,
        // expanded, its text. Custom entries never reach the model.
        const update: MemoryUpdate = {
          directory: memoryDirectory,
          saved: memories
            .filter((memory) => writtenFileNames.includes(memory.file))
            .map(({ file, description, content }) => ({ file, description, content, updated: existingFiles.includes(file) })),
          removed: deletedFiles,
        };
        pi.appendEntry("memory-update", update);
      })
      .catch((error) => {
        if (hasUI) ui.notify(`Memory update failed: ${error instanceof Error ? error.message : error}`, "warning");
      });
  });

  // `● Memory(3 updated, 1 removed)`. A click opens it to a line per file, each a link to open it;
  // Ctrl+O also shows what each saved memory says. Kept here because Pi rebuilds the component on redraws.
  const openedEntries = new Set<string>();
  pi.registerEntryRenderer<MemoryUpdate>("memory-update", (entry, { expanded }, theme) => {
    const update = entry.data;
    if (!update) return undefined;
    const home = homedir();
    const shownDirectory = update.directory.startsWith(`${home}/`) ? `~${update.directory.slice(home.length)}` : update.directory;
    function link(file: string): string {
      return `\x1b]8;;file://${join(update.directory, file)}\x07${theme.fg("accent", file)}\x1b]8;;\x07`;
    }
    const title = `${theme.fg("success", "●")} ${theme.bold("Memory")}`;
    const updatedCount = update.saved.filter((memory) => memory.updated).length;
    const counts = [
      [update.saved.length - updatedCount, "saved"],
      [updatedCount, "updated"],
      [update.removed.length, "removed"],
    ].filter(([count]) => count).map(([count, verb]) => `${count} ${verb}`).join(", ");
    const lines = [`${title}(${shownDirectory})`];
    const results = [
      ...update.saved.map((memory) => `${memory.updated ? "Updated" : "Saved"} ${link(memory.file)}${memory.description ? theme.fg("muted", ` — ${memory.description}`) : ""}`),
      ...update.removed.map((file) => `Removed ${theme.fg("muted", file)}`),
    ];
    results.forEach((result, index) => lines.push(`  ${index === 0 ? `${theme.fg("muted", "⎿")}  ` : "   "}${result}`));
    if (expanded) {
      for (const memory of update.saved) {
        lines.push("", `     ${theme.bold(memory.file)}`, ...memory.content.trim().split("\n").map((line) => `     ${theme.fg("muted", line)}`));
      }
    }
    const shownText = () => (expanded || openedEntries.has(entry.id) ? lines.join("\n") : `${title}(${counts})`);
    const text = new Text(shownText(), 1, 0);
    return new MouseRegion(text, (event) => {
      if (expanded || event.type !== "click" || event.button !== "left") return undefined;
      if (!openedEntries.delete(entry.id)) openedEntries.add(entry.id);
      text.setText(shownText());
      return { handled: true };
    });
  });

  // Quitting exits the process right after shutdown handlers, so let a pending update finish.
  pi.on("session_shutdown", async (event) => {
    if (event.reason !== "quit") return;
    const timeout = new Promise((resolve) => setTimeout(resolve, shutdownWaitMilliseconds).unref());
    await Promise.race([curatorQueue, timeout]);
  });
}
