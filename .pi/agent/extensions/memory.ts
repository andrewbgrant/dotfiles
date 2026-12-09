import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { uuidv7 } from "@earendil-works/pi-ai";
import {
  convertToLlm,
  getAgentDir,
  serializeConversation,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";

const indexLineLimit = 200;
const conversationCharacterLimit = 60_000;
const memoryFileNamePattern = /^[a-z0-9][a-z0-9-]*\.md$/;

const curatorPrompt = `You maintain the long-term memory of a coding agent for one project. Given the current memory files and the latest conversation, return the changes needed.

Keep only what will matter in future sessions and can't be read from the code, git history or AGENTS.md:
- user: who the user is, their role, expertise and preferences
- feedback: how the user wants the agent to work, both corrections and confirmed approaches, with the why
- project: ongoing goals, decisions and constraints; convert relative dates to absolute
- reference: pointers to external resources (URLs, dashboards, tickets)
Explicit requests to remember or forget something always apply.

One fact per file. Update an existing file rather than adding a near-duplicate. Delete memories the conversation shows are wrong, finished or superseded, and time-bound ones whose date has passed. Most conversations need no changes: return empty lists.

File format:
---
name: <kebab-case slug, same as the file name without .md>
description: <one-line summary used to decide relevance>
type: user | feedback | project | reference
---
<the fact; for feedback and project add **Why:** and **How to apply:** lines>

Reply with only JSON: {"write":[{"file":"slug.md","content":"<whole file>"}],"delete":["slug.md"]}`;

type MemoryChanges = {
  write?: { file: string; content: string }[];
  delete?: string[];
};

/**
 * Per-project memory that maintains itself, modelled on Claude Code's auto-memory.
 * After each run settles, a background model call reads the new conversation and the
 * memory files and writes, updates or deletes memories. The main agent only sees the
 * MEMORY.md index, so the context cost is one line per memory.
 */
export default function memoryExtension(pi: ExtensionAPI): void {
  let unprocessedMessages: AgentMessage[] = [];
  let curatorQueue = Promise.resolve();

  function memoryDirectoryFor(cwd: string): string {
    const projectFolderName = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
    return join(getAgentDir(), "memory", projectFolderName);
  }

  pi.on("before_agent_start", (event, ctx) => {
    const memoryDirectory = memoryDirectoryFor(ctx.cwd);
    const indexPath = join(memoryDirectory, "MEMORY.md");
    const indexText = existsSync(indexPath) ? readFileSync(indexPath, "utf8").trim() : "";
    if (!indexText) {
      delete event.systemPromptOptions.sections.memory;
      return;
    }

    const shownIndex = indexText.split("\n").slice(0, indexLineLimit).join("\n");
    event.systemPromptOptions.sections.memory = `Project memory in \`${memoryDirectory}/\`, kept up to date automatically after each run; don't save or edit memories yourself. Read a file when its line is relevant, and verify files or flags it names still exist before relying on them.
${shownIndex}`;
  });

  pi.on("agent_end", (event) => {
    unprocessedMessages.push(...event.messages);
  });

  pi.on("agent_settled", (event, ctx) => {
    const messages = unprocessedMessages;
    unprocessedMessages = [];
    const model = ctx.model;
    if (event.aborted || !model || messages.length === 0) return;

    const memoryDirectory = memoryDirectoryFor(ctx.cwd);
    const modelRegistry = ctx.modelRegistry;
    const hasUI = ctx.hasUI;
    const ui = ctx.ui;

    curatorQueue = curatorQueue
      .then(async () => {
        const conversationMessages = convertToLlm(messages).filter(
          (message) => message.role !== "toolResult",
        );
        const conversationText = serializeConversation(conversationMessages).slice(
          -conversationCharacterLimit,
        );

        const existingFiles = existsSync(memoryDirectory)
          ? readdirSync(memoryDirectory).filter(
              (file) => memoryFileNamePattern.test(file) && file !== "MEMORY.md",
            )
          : [];
        const existingMemoriesText =
          existingFiles
            .map((file) => `<file name="${file}">\n${readFileSync(join(memoryDirectory, file), "utf8")}</file>`)
            .join("\n") || "(none)";

        const today = new Date().toISOString().slice(0, 10);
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
          { maxTokens: 4096, cacheRetention: "none", sessionId: uuidv7() },
        );

        const responseText = response.content
          .filter((part): part is { type: "text"; text: string } => part.type === "text")
          .map((part) => part.text)
          .join("");
        const jsonText = responseText.slice(responseText.indexOf("{"), responseText.lastIndexOf("}") + 1);
        if (!jsonText) return;
        const changes = JSON.parse(jsonText) as MemoryChanges;

        const writtenFiles = (changes.write ?? []).filter(
          (change) => memoryFileNamePattern.test(change.file) && change.file !== "MEMORY.md",
        );
        const deletedFiles = (changes.delete ?? []).filter((file) => existingFiles.includes(file));
        if (writtenFiles.length === 0 && deletedFiles.length === 0) return;

        mkdirSync(memoryDirectory, { recursive: true });
        for (const change of writtenFiles) {
          writeFileSync(join(memoryDirectory, change.file), `${change.content.trim()}\n`);
        }
        for (const file of deletedFiles) {
          rmSync(join(memoryDirectory, file));
        }

        // Rebuild the index from each memory's frontmatter so it can't drift from the files.
        const memoryFiles = readdirSync(memoryDirectory)
          .filter((file) => memoryFileNamePattern.test(file) && file !== "MEMORY.md")
          .sort();
        const indexLines = memoryFiles.map((file) => {
          const content = readFileSync(join(memoryDirectory, file), "utf8");
          const name = content.match(/^name:\s*(.+)$/m)?.[1].trim() ?? file.replace(/\.md$/, "");
          const description = content.match(/^description:\s*(.+)$/m)?.[1].trim() ?? "";
          return `- [${name}](${file}) — ${description}`;
        });
        writeFileSync(join(memoryDirectory, "MEMORY.md"), indexLines.length ? `${indexLines.join("\n")}\n` : "");

        if (hasUI) {
          const summary = [
            writtenFiles.length ? `saved ${writtenFiles.map((change) => change.file).join(", ")}` : "",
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
}
