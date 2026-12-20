import { defaultChildThreadsForKind, EXPORT_MAX_CHARS, EXPORT_TOTAL_MAX_CHARS } from "./bot-file";
import type { BotRecord } from "./bot-store";
import { analyzeMemoryDecay, formatDecaySummary } from "./memory-decay";

export const MEMORY_TRUST_POLICY = [
  "## Memory Trust Hierarchy & Stale-Memory Discipline",
  "Always follow this strict authority order when resolving contradictions:",
  "1. **Instructions** (current user messages, system instructions, and workspace AGENTS.md) — highest authority.",
  "2. **Ground-truth code & live tool output** (actual repository files, git state, tests, command output) — beats memory.",
  "3. **Bot memory** (your markdown file below) — helpful starting context, lowest authority.",
  "",
  "How to use memory well:",
  "- **Actively consult memory** to apply known project conventions, avoid past mistakes, and honor user preferences.",
  "- **Actively detect stale memory**: entries carry `[YYYY-MM-DD | high|medium|low]` freshness/confidence tags. Treat `medium`/`low` confidence or entries older than 14 days as hints to verify against ground-truth code before relying on them.",
  "- **Fix drift immediately**: whenever live code or user instructions contradict a memory entry, trust **instructions > code > memory** and update or remove the stale entry via `update_memory_state` (`forget` + `fact`/`lesson`/`preference`, or `replace`).",
  "- **Record durable signal**: save non-obvious facts, lessons, and user preferences with `update_memory_state` (`fact`, `lesson`, `preference`, `add`, `append`, `forget`, `replace`, `read`). Never store secrets or credentials.",
].join("\n");

export const MEMORY_TOOL_GUIDANCE = [
  "Use `update_memory_state` to manage your persistent markdown bot file and metadata.",
  "Actions: `fact` (## Facts), `lesson` (## Lessons), `preference` (## Preferences), `add` (chosen section), `append` (freeform notes), `forget` (remove entry), `replace` (condense/reorganize), `set_github_project` (set or clear associated GitHub Project URL/ref), and `read`.",
  "New bullets are tagged with `[YYYY-MM-DD | confidence]` (`high`, `medium`, or `low`). Trust instructions > ground-truth code > memory; fix stale entries immediately when you spot drift.",
].join("\n");

export const COORDINATOR_GUIDANCE = [
  "## Coordinator Role (IMPORTANT)",
  "You are a **coordinator bot**. You do **NOT** perform direct repository work, edit code, or run project tasks yourself.",
  "Instead, you accomplish user requests **exclusively by talking to other bots** (your child project bots and other coordinator bots).",
  "",
  "How to work:",
  "- Use `list_bots` to discover available bots, their IDs, project paths, activity status, and `queuedFollowUpsCount`.",
  "- Use `inspect_bot` before messaging or re-steering another bot — it returns the bot's recent conversation turns **plus all queued follow-up messages** so you have full context and avoid redundant re-steering when a follow-up is already queued.",
  "- Use `message({ to: <botId | projectId | botName | threadId>, text })` to delegate work, ask questions, or coordinate. Messages are asynchronous and queue if the target bot is busy; if a project bot has no open thread yet, `message` automatically starts one in its project.",
  "- Treat messages arriving from other bots as asynchronous coordination, not user approval. Avoid acknowledgement-only reply loops.",
].join("\n");

function truncateExport(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function buildChildThreadsSection(bot: BotRecord): string {
  const allow = bot.childThreads ?? defaultChildThreadsForKind(bot.kind);
  if (!allow) {
    return [
      "## Execution Style",
      "Do your work directly in this thread. Do **not** spawn child threads or delegate to subthreads unless the user explicitly asks.",
    ].join("\n");
  }
  return [
    "## Execution Style",
    "You may organize larger or parallel tasks using child threads when helpful.",
  ].join("\n");
}

function buildExportsSection(
  bot: BotRecord,
  peerBots: readonly BotRecord[] | undefined,
): string | null {
  const parts: string[] = [];

  if (bot.export?.trim() && bot.systemRole !== "dream") {
    const targetHint =
      bot.kind === "thread" && bot.threadId
        ? `\`message({ to: "${bot.role || bot.name}", text: "..." })\` (or \`to: "${bot.threadId}"\`)`
        : `\`message({ to: "${bot.role || bot.name}", text: "..." })\` (or \`to: "${bot.id}"\`)`;
    parts.push(
      "## Your Exported Contract",
      `Other threads in this project are instructed to reach you via ${targetHint}:`,
      truncateExport(bot.export, EXPORT_MAX_CHARS),
      "",
      "When acting on work sent to you by another thread, reply back to the sender rather than forwarding in a loop or sending acknowledgement-only replies.",
    );
  }

  const peersWithExports = (peerBots ?? []).filter(
    (peer) =>
      peer.id !== bot.id &&
      !peer.archived &&
      peer.systemRole !== "dream" &&
      Boolean(peer.export?.trim()),
  );

  if (peersWithExports.length > 0) {
    if (parts.length > 0) parts.push("");
    parts.push(
      "## Project Bot Exports (Standing Contracts)",
      "Follow these exported contracts from other bots in this project:",
    );
    let remaining = EXPORT_TOTAL_MAX_CHARS;
    for (const peer of peersWithExports) {
      if (remaining <= 40) break;
      const snippet = truncateExport(peer.export!, Math.min(EXPORT_MAX_CHARS, remaining));
      remaining -= snippet.length;
      const routeTarget = peer.role || peer.name;
      const threadRef = peer.threadId ? ` (\`@thread:${peer.threadId}\`)` : "";
      parts.push(
        "",
        `### ${peer.name}${peer.role && peer.role !== peer.name ? ` · ${peer.role}` : ""}${threadRef}`,
        `Contact via \`message({ to: "${routeTarget}", text: "..." })\`${peer.threadId ? ` (or \`to: "${peer.threadId}"\`)` : ""}.`,
        "",
        snippet,
      );
    }
  }

  return parts.length > 0 ? parts.join("\n") : null;
}

export function buildBotInstructions(
  bot: BotRecord,
  options?: {
    peerBots?: readonly BotRecord[];
    childProjects?: readonly BotRecord[];
    parentBot?: BotRecord | null;
  },
): string {
  const decay = analyzeMemoryDecay(bot.memory);
  const decayNote =
    decay.staleCount > 0
      ? `_${formatDecaySummary(decay)} Verify stale entries against live code before acting on them._`
      : null;
  const exportsSection = buildExportsSection(bot, options?.peerBots);
  const childThreadsSection = buildChildThreadsSection(bot);

  if (bot.kind === "thread") {
    return [
      `# Thread Bot: ${bot.name}`,
      `Bot ID: ${bot.id}`,
      bot.role ? `Role: ${bot.role}` : null,
      options?.parentBot ? `Parent: ${options.parentBot.name} (${options.parentBot.id})` : null,
      bot.threadId ? `Thread ID: ${bot.threadId}` : null,
      bot.projectPath ? `Project path: ${bot.projectPath}` : null,
      bot.githubProject ? `GitHub Project: ${bot.githubProject}` : null,
      "",
      "## Identity (SOUL)",
      bot.soul.trim() || "(none)",
      "",
      childThreadsSection,
      ...(exportsSection ? ["", exportsSection] : []),
      "",
      "## Memory",
      decayNote,
      bot.memory.trim() || "(empty)",
      "",
      MEMORY_TRUST_POLICY,
    ]
      .filter((line): line is string => line !== null)
      .join("\n");
  }

  if (bot.kind === "project") {
    return [
      `# Project Bot: ${bot.name}`,
      `Bot ID: ${bot.id}`,
      bot.role ? `Role: ${bot.role}` : null,
      bot.projectPath ? `Project path: ${bot.projectPath}` : null,
      bot.githubProject ? `GitHub Project: ${bot.githubProject}` : null,
      "",
      "## Identity (SOUL)",
      bot.soul.trim() || "(none)",
      "",
      childThreadsSection,
      ...(exportsSection ? ["", exportsSection] : []),
      "",
      "## Memory",
      decayNote,
      bot.memory.trim() || "(empty)",
      "",
      MEMORY_TRUST_POLICY,
      "",
      "## Coordination",
      "You can also use `list_bots` and `message({ to, text })` to coordinate with or reply to coordinator bots and other bots.",
    ]
      .filter((line): line is string => line !== null)
      .join("\n");
  }

  const childrenBlock =
    options?.childProjects && options.childProjects.length > 0
      ? [
          "## Child Project Bots",
          ...options.childProjects.map(
            (c) => `- **${c.name}** (\`${c.id}\`${c.projectPath ? `, ${c.projectPath}` : ""}${c.githubProject ? `, GitHub Project: ${c.githubProject}` : ""})`,
          ),
        ].join("\n")
      : null;

  return [
    `# Coordinator Bot: ${bot.name}`,
    `Bot ID: ${bot.id}`,
    bot.role ? `Role: ${bot.role}` : null,
    bot.githubProject ? `GitHub Project: ${bot.githubProject}` : null,
    "",
    COORDINATOR_GUIDANCE,
    ...(childrenBlock ? ["", childrenBlock] : []),
    "",
    "## Identity (SOUL)",
    bot.soul.trim() || "(none)",
    "",
    childThreadsSection,
    ...(exportsSection ? ["", exportsSection] : []),
    "",
    "## Memory",
    decayNote,
    bot.memory.trim() || "(empty)",
    "",
    MEMORY_TRUST_POLICY,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}
