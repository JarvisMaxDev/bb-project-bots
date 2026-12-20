import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  computeBackoffMs,
  DEFAULT_LEASE_MS,
  evaluateAutomatedThread,
  isMeaningfulHumanUserTurn,
  systemTimezone,
  type AutomatedThreadDefinition,
  type AutomatedThreadEvaluation,
  type AutomatedThreadRuntimeState,
} from "./automated-threads";
import type { BotRecord, BotStore, DreamSessionTarget, ProjectSummary } from "./bot-store";
import { analyzeMemoryDecay, formatDecaySummary, todayIsoDate } from "./memory-decay";
import { getPersonalProjectId, listStandardProjects, type ResolvedBotTarget } from "./messaging";

export const DREAM_MARKER = /^\[bb-project-bot-dream:([a-f0-9-]{36})\]/;

export type UnprocessedConversation = {
  threadId: string;
  title: string;
  maxSeq: number;
  newTurns: number;
  newUserTurns: number;
  turns: Array<{ role: "user" | "assistant"; preview: string }>;
};

export type DreamRunResult = {
  botId: string;
  botName: string;
  status: "completed" | "skipped" | "error";
  processedConversations: number;
  summary: string;
};

export const MIN_DREAM_NEW_TURNS = 10;
export const MIN_DREAM_USER_TURNS = 2;

const MAX_THREADS_PER_DREAM = 8;
const MAX_TURNS_PER_THREAD = 12;
const MAX_PREVIEW_CHARS = 450;

export function meetsDreamSignificanceThreshold(unprocessed: readonly UnprocessedConversation[]): {
  ok: boolean;
  totalNewTurns: number;
  totalNewUserTurns: number;
} {
  let totalNewTurns = 0;
  let totalNewUserTurns = 0;
  for (const c of unprocessed) {
    totalNewTurns += c.newTurns;
    totalNewUserTurns += c.newUserTurns;
  }
  return {
    ok: totalNewTurns >= MIN_DREAM_NEW_TURNS && totalNewUserTurns >= MIN_DREAM_USER_TURNS,
    totalNewTurns,
    totalNewUserTurns,
  };
}

export function buildDreamPrompt(
  bot: BotRecord,
  unprocessed: UnprocessedConversation[],
  options?: {
    sameProjectPeerMemories?: Array<{ botName: string; role: string; memory: string }>;
    now?: number;
  },
): string {
  const now = options?.now ?? Date.now();
  const today = todayIsoDate(now);
  const decay = analyzeMemoryDecay(bot.memory, now);
  const staleEntries = decay.entries.filter((e) => e.bucket !== "fresh");

  const conversationBlocks = unprocessed.length
    ? unprocessed
        .map((c) => {
          const lines = c.turns.map(
            (t) => `  - **${t.role}**: ${t.preview.replace(/\s+/g, " ").slice(0, MAX_PREVIEW_CHARS)}`,
          );
          return [`### Conversation: ${c.title} (${c.threadId}, seq ${c.maxSeq})`, ...lines].join("\n");
        })
        .join("\n\n")
    : "_No new conversations since last dream — focus on pruning stale or redundant memory entries._";

  const staleBlock = staleEntries.length
    ? staleEntries
        .slice(0, 20)
        .map((e) => `- [${e.bucket}${e.date ? `, ${e.date}` : ""}${e.confidence ? `, ${e.confidence}` : ""}] (${e.section}) ${e.text}`)
        .join("\n")
    : "_No stale entries detected._";

  const peerBlock =
    options?.sameProjectPeerMemories && options.sameProjectPeerMemories.length > 0
      ? [
          "## Same-Project Bot Memories (read-only context — do NOT duplicate facts already stored here)",
          ...options.sameProjectPeerMemories.map(
            (p) =>
              `### ${p.botName}${p.role ? ` (${p.role})` : ""}\n\`\`\`markdown\n${p.memory.trim() || "(empty)"}\n\`\`\``,
          ),
          "",
        ].join("\n")
      : "";

  return [
    `# Dream Mode — Memory Consolidation for ${bot.name} (${bot.role || bot.kind})`,
    `Today's date: **${today}**`,
    "",
    "You are running Dream Mode for this bot. Your **ONLY** job is to consolidate and clean up this bot's markdown memory file using `update_memory_state`.",
    "- Do **NOT** edit repository files, run project commands, or modify exports, SOUL, or any other bot's memory.",
    "- Do **NOT** copy facts across projects.",
    "",
    "## Trust & Quality Bar",
    "- Trust hierarchy: **User/system instructions > Ground-truth code > Bot memory**.",
    "- The bar for keeping any entry: **will a future session make a better decision because this memory exists?** If not, drop it.",
    "- Tag every bullet with `[YYYY-MM-DD | high|medium|low]`:",
    "  - `high`: directly confirmed by the user or live tool/code output.",
    "  - `medium`: synthesized across conversations, not freshly re-verified.",
    "  - `low`: tentative inference or aging assumption.",
    "",
    peerBlock,
    "## Phase 1 — Orient (Current Memory & Staleness)",
    formatDecaySummary(decay),
    "",
    "### Flagged / Aging Entries",
    staleBlock,
    "",
    "### Current Memory File",
    "```markdown",
    bot.memory.trim() || "## Facts\n\n## Lessons\n\n## Preferences",
    "```",
    "",
    "## Phase 2 — Signal (Unprocessed Conversations Since Last Dream)",
    conversationBlocks,
    "",
    "## Phase 3 & 4 — Consolidate & Prune",
    "1. Extract durable facts, lessons, and user preferences from the unprocessed conversations.",
    "2. Resolve contradictions at the source (replace or delete outdated claims — never keep both).",
    "3. Normalize relative dates ('yesterday', 'last week') to absolute `YYYY-MM-DD` dates.",
    "4. Prune hard-stale (>45d), prune-candidate (>90d), or easily re-derivable fluff.",
    "5. Keep the structure clean under `## Facts`, `## Lessons`, `## Preferences` (and optional `## Notes`).",
    "6. If there are meaningful updates, call `update_memory_state({ action: \"replace\", text: \"...\" })` once with the full consolidated markdown body, then reply with a concise 1-sentence summary of what changed. If nothing needs updating, do NOT call `update_memory_state` and reply with exactly: `Nothing to do.`",
  ]
    .filter(Boolean)
    .join("\n");
}

async function collectUnprocessed(
  bb: BbPluginApi,
  store: BotStore,
  target: ResolvedBotTarget,
  sinceTimestamp: number | null,
  options?: {
    processedThreadSeq?: Record<string, number>;
    excludeAutomation?: boolean;
  },
): Promise<UnprocessedConversation[]> {
  const dreamState = store.getDreamState(target.bot.id);
  const seqMap = options?.processedThreadSeq ?? dreamState.processedThreadSeq;
  const excludeAutomation = options?.excludeAutomation ?? true;
  const dreamBotThreadIds = new Set(
    store
      .listThreadBots({ includeArchived: true, includeDream: true })
      .filter((b) => b.systemRole === "dream" && b.threadId)
      .map((b) => b.threadId!),
  );
  const automatedThreadIds = excludeAutomation ? store.allAutomatedThreadIds() : new Set<string>();
  const threads = await bb.sdk.threads.list({
    archived: false,
    limit: 200,
    ...(target.kind === "project" ? { projectId: target.project.id } : {}),
  });

  const matching = threads
    .filter((t) => {
      if (t.archivedAt !== null || t.deletedAt !== null || t.visibility === "hidden") return false;
      if (dreamBotThreadIds.has(t.id) || store.getDreamSession(t.id)) return false;
      if (excludeAutomation && automatedThreadIds.has(t.id)) return false;
      if (t.status === "active" || t.status === "starting") return false;
      if (sinceTimestamp !== null && t.updatedAt <= sinceTimestamp) return false;
      if (target.kind === "thread") {
        return t.id === target.bot.threadId || store.threadBinding(t.id) === target.bot.id;
      }
      if (target.kind === "coordinator") {
        return store.threadBinding(t.id) === target.bot.id;
      }
      return t.projectId === target.project.id && !store.threadBinding(t.id);
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_THREADS_PER_DREAM * 2);

  const unprocessed: UnprocessedConversation[] = [];
  for (const thread of matching) {
    if (unprocessed.length >= MAX_THREADS_PER_DREAM) break;
    const outline = await bb.sdk.threads.conversationOutline({ threadId: thread.id }).catch(() => null);
    if (!outline || outline.maxSeq <= 0) continue;
    const lastSeq = seqMap[thread.id] ?? 0;
    const deltaSeq = outline.maxSeq - lastSeq;
    if (deltaSeq <= 0) continue;

    const newSliceCount = Math.min(outline.items.length, deltaSeq);
    const newItems = newSliceCount > 0 ? outline.items.slice(-newSliceCount) : [];
    const newUserTurns = newItems.filter((item) =>
      isMeaningfulHumanUserTurn(item, excludeAutomation),
    ).length;
    const newTurns = Math.max(deltaSeq, newItems.length);

    const turns = outline.items.slice(-MAX_TURNS_PER_THREAD).map((item) => ({
      role: item.role,
      preview: item.preview,
    }));
    if (!turns.length) continue;

    unprocessed.push({
      threadId: thread.id,
      title: thread.title || thread.titleFallback || thread.id,
      maxSeq: outline.maxSeq,
      newTurns,
      newUserTurns,
      turns,
    });
  }
  return unprocessed;
}

// Per-root serialization chains so each root's Dream thread runs one turn at a time
const rootChains = new Map<string, Promise<unknown>>();
function enqueueForRoot<T>(rootBotId: string, fn: () => Promise<T>): Promise<T> {
  const prev = rootChains.get(rootBotId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  rootChains.set(rootBotId, next);
  void next.finally(() => {
    if (rootChains.get(rootBotId) === next) rootChains.delete(rootBotId);
  }).catch(() => {});
  return next;
}

async function resolveRootForTarget(
  bb: BbPluginApi,
  store: BotStore,
  target: ResolvedBotTarget,
): Promise<{ rootBot: BotRecord; projects: ProjectSummary[] }> {
  const projects = await listStandardProjects(bb);
  if (target.kind === "coordinator") {
    return { rootBot: target.bot, projects };
  }
  if (target.kind === "project") {
    if (target.bot.parentId) {
      const coord = store.readCoordinatorBot(target.bot.parentId);
      if (coord) return { rootBot: coord, projects };
    }
    return { rootBot: target.bot, projects };
  }
  // Thread bot: climb parentId -> project bot -> optional coordinator
  if (target.bot.parentId) {
    const coord = store.readCoordinatorBot(target.bot.parentId);
    if (coord) return { rootBot: coord, projects };
    const parentProj = projects.find((p) => store.readProjectBot(p).id === target.bot.parentId);
    if (parentProj) {
      const projBot = store.readProjectBot(parentProj);
      if (projBot.parentId) {
        const grandCoord = store.readCoordinatorBot(projBot.parentId);
        if (grandCoord) return { rootBot: grandCoord, projects };
      }
      return { rootBot: projBot, projects };
    }
  }
  return { rootBot: target.bot, projects };
}

async function isThreadAlive(bb: BbPluginApi, threadId: string): Promise<boolean> {
  const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
  return Boolean(thread && thread.archivedAt === null && thread.deletedAt === null);
}

async function ensureUsableRootDreamThread(
  bb: BbPluginApi,
  store: BotStore,
  rootBot: BotRecord,
): Promise<string | null> {
  const existingDreamBot = store.findDreamBotForRoot(rootBot.id);
  if (existingDreamBot?.threadId && (await isThreadAlive(bb, existingDreamBot.threadId))) {
    return existingDreamBot.threadId;
  }
  // Adopt legacy v1 dreamThreadId for the first coordinator root if still alive
  if (rootBot.kind === "coordinator") {
    const legacyId = store.getLegacyDreamThreadId();
    if (legacyId && (await isThreadAlive(bb, legacyId))) {
      store.upsertDreamBot({ rootBotId: rootBot.id, rootName: rootBot.name, threadId: legacyId });
      store.clearLegacyDreamThreadId();
      return legacyId;
    }
  }
  return null;
}

function sameProjectPeerMemoriesFor(
  store: BotStore,
  target: ResolvedBotTarget,
  projects: ProjectSummary[],
): Array<{ botName: string; role: string; memory: string }> {
  // Coordinators never see child project memories (prevents cross-project leakage)
  if (target.kind === "coordinator") return [];
  const project =
    target.kind === "project"
      ? target.project
      : target.parentProject ??
        projects.find((p) => store.readProjectBot(p).id === target.bot.parentId);
  if (!project) return [];
  const projectBot = store.readProjectBot(project);
  const siblings = store.listThreadBotsForParent(projectBot.id, {
    includeArchived: false,
    includeDream: false,
  });
  const peers = [projectBot, ...siblings].filter((b) => b.id !== target.bot.id);
  return peers
    .filter((b) => b.memory.trim().length > 0)
    .map((b) => ({ botName: b.name, role: b.role, memory: b.memory }));
}

function dreamSessionTargetFor(target: ResolvedBotTarget): DreamSessionTarget {
  return {
    botId: target.bot.id,
    kind: target.kind,
    ...(target.kind === "project"
      ? { projectId: target.project.id }
      : target.kind === "thread" && target.parentProject
        ? { projectId: target.parentProject.id }
        : {}),
  };
}

async function runSingleDreamTurn(
  bb: BbPluginApi,
  store: BotStore,
  rootBot: BotRecord,
  target: ResolvedBotTarget,
  prompt: string,
  clearContextBeforeSend: boolean,
  overrides?: { providerId?: string; model?: string; hidden?: boolean },
): Promise<string> {
  const config = store.getDreamConfig();
  const providerId = overrides?.providerId || config.providerId;
  const model = overrides?.model || config.model;
  const visibility = overrides?.hidden ? "hidden" : "visible";
  const dreamTarget = dreamSessionTargetFor(target);
  let dreamThreadId = await ensureUsableRootDreamThread(bb, store, rootBot);

  if (dreamThreadId) {
    if (clearContextBeforeSend) {
      await bb.sdk.threads.clearContext({ threadId: dreamThreadId }).catch(() => {});
    }
    store.registerDreamSession(dreamThreadId, dreamTarget);
    await bb.sdk.threads.send({
      threadId: dreamThreadId,
      input: [{ type: "text", text: prompt, mentions: [] }],
      mode: "queue-if-active",
    });
  } else {
    const personalProjectId = await getPersonalProjectId(bb);
    const dreamToken = randomUUID();
    store.stageDreamStart(dreamToken, dreamTarget);
    const spawned = await bb.sdk.threads.spawn({
      projectId: personalProjectId,
      providerId,
      model,
      visibility,
      environment: { type: "host", workspace: { type: "personal" } },
      input: [
        { type: "text", text: prompt, mentions: [] },
        {
          type: "text",
          text: `[bb-project-bot-dream:${dreamToken}]\nDream consolidation session for ${target.bot.name} (${target.bot.id}).`,
          mentions: [],
          visibility: "agent-only",
        },
      ],
    } as Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0]);

    dreamThreadId = spawned.id;
    store.upsertDreamBot({ rootBotId: rootBot.id, rootName: rootBot.name, threadId: dreamThreadId });
    store.registerDreamSession(dreamThreadId, dreamTarget);
    store.consumeDreamStart(dreamToken);
    await bb.sdk.threads.update({ threadId: dreamThreadId, title: `🌙 Dream · ${rootBot.name}` }).catch(() => {});
  }

  let settled = false;
  try {
    await bb.sdk.threads.wait({ threadId: dreamThreadId, status: "idle", timeoutMs: 120_000 });
    settled = true;
  } finally {
    // Only clear the persisted dream session once the thread actually reached idle;
    // if wait() timed out while the turn is still running, keep the TTL-bounded
    // persisted target so a late update_memory_state call never falls back to the Dream bot.
    if (settled) {
      store.clearDreamSession(dreamThreadId);
    }
  }
  return dreamThreadId;
}

export async function runDreamForBot(
  bb: BbPluginApi,
  store: BotStore,
  target: ResolvedBotTarget,
  publish: () => void,
  options?: { force?: boolean },
): Promise<DreamRunResult> {
  if (target.bot.systemRole === "dream" || (!options?.force && target.bot.dream === "off")) {
    return {
      botId: target.bot.id,
      botName: target.bot.name,
      status: "skipped",
      processedConversations: 0,
      summary: "Dream Mode is off for this bot.",
    };
  }

  const { rootBot, projects } = await resolveRootForTarget(bb, store, target);

  return enqueueForRoot(rootBot.id, async (): Promise<DreamRunResult> => {
    const config = store.getDreamConfig();
    if (!config.providerId || !config.model) {
      return {
        botId: target.bot.id,
        botName: target.bot.name,
        status: "error",
        processedConversations: 0,
        summary: "Choose a Dream agent/provider and model in Dream Settings first.",
      };
    }

    try {
      const bot =
        target.kind === "project" ? store.ensureProjectBot(target.project).bot : target.bot;
      const dreamState = store.getDreamState(bot.id);
      const periodStart = options?.force
        ? null
        : dreamState.lastDreamAt ?? Date.now() - config.intervalMinutes * 60_000;
      const unprocessed = await collectUnprocessed(bb, store, target, periodStart);
      if (!options?.force) {
        if (unprocessed.length === 0) {
          return {
            botId: bot.id,
            botName: bot.name,
            status: "skipped",
            processedConversations: 0,
            summary: "Nothing to do — no activity in this dream period.",
          };
        }
        const sig = meetsDreamSignificanceThreshold(unprocessed);
        if (!sig.ok) {
          return {
            botId: bot.id,
            botName: bot.name,
            status: "skipped",
            processedConversations: 0,
            summary: `Nothing to do — below significance threshold (${sig.totalNewTurns} turns, ${sig.totalNewUserTurns} user turns; need ${MIN_DREAM_NEW_TURNS}+ turns and ${MIN_DREAM_USER_TURNS}+ user turns).`,
          };
        }
      }

      const peerMemories = sameProjectPeerMemoriesFor(store, target, projects);
      const prompt = buildDreamPrompt(bot, unprocessed, {
        sameProjectPeerMemories: peerMemories,
      });

      await runSingleDreamTurn(bb, store, rootBot, target, prompt, true);

      const seqUpdates: Record<string, number> = {};
      for (const c of unprocessed) seqUpdates[c.threadId] = c.maxSeq;
      const summary =
        unprocessed.length > 0
          ? `Processed ${unprocessed.length} conversation${unprocessed.length === 1 ? "" : "s"}.`
          : "Pruned stale memory.";

      store.updateDreamState(bot.id, {
        lastDreamAt: Date.now(),
        lastDreamSummary: summary,
        lastDreamError: null,
        processedThreadSeq: seqUpdates,
      });
      publish();

      return {
        botId: bot.id,
        botName: bot.name,
        status: "completed",
        processedConversations: unprocessed.length,
        summary,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      store.updateDreamState(target.bot.id, { lastDreamError: message });
      publish();
      return {
        botId: target.bot.id,
        botName: target.bot.name,
        status: "error",
        processedConversations: 0,
        summary: message,
      };
    }
  });
}

/**
 * Runs Dream Mode for a root bot's entire tree, grouped strictly by project so
 * clearContext() always fires on project switch and same-project memories are
 * supplied once per project group without leaking across projects.
 */
export async function runDreamForRoot(
  bb: BbPluginApi,
  store: BotStore,
  rootBot: BotRecord,
  projects: ProjectSummary[],
  publish: () => void,
  options?: { force?: boolean; maxBots?: number },
): Promise<DreamRunResult[]> {
  return enqueueForRoot(rootBot.id, async () => {
    const config = store.getDreamConfig();
    if (!config.providerId || !config.model) return [];

    const intervalMs = config.intervalMinutes * 60_000;
    const now = Date.now();
    const groups: Array<{ scopeKey: string; targets: ResolvedBotTarget[] }> = [];

    if (rootBot.kind === "coordinator") {
      if (rootBot.dream !== "off") {
        groups.push({ scopeKey: `coord:${rootBot.id}`, targets: [{ kind: "coordinator", bot: rootBot }] });
      }
      const childProjects = projects.filter((p) => store.readProjectBot(p).parentId === rootBot.id);
      for (const project of childProjects) {
        const projBot = store.readProjectBot(project);
        const groupTargets: ResolvedBotTarget[] = [];
        if (projBot.materialized && projBot.dream !== "off") {
          groupTargets.push({ kind: "project", bot: projBot, project });
        }
        const threadBots = store
          .listThreadBotsForParent(projBot.id, { includeArchived: false, includeDream: false })
          .filter((b) => b.dream !== "off");
        for (const tb of threadBots) {
          groupTargets.push({ kind: "thread", bot: tb, parentProject: project });
        }
        if (groupTargets.length > 0) {
          groups.push({ scopeKey: `proj:${project.id}`, targets: groupTargets });
        }
      }
    } else if (rootBot.kind === "project") {
      const project = projects.find((p) => store.readProjectBot(p).id === rootBot.id);
      if (project) {
        const groupTargets: ResolvedBotTarget[] = [];
        if (rootBot.materialized && rootBot.dream !== "off") {
          groupTargets.push({ kind: "project", bot: rootBot, project });
        }
        const threadBots = store
          .listThreadBotsForParent(rootBot.id, { includeArchived: false, includeDream: false })
          .filter((b) => b.dream !== "off");
        for (const tb of threadBots) {
          groupTargets.push({ kind: "thread", bot: tb, parentProject: project });
        }
        if (groupTargets.length > 0) {
          groups.push({ scopeKey: `proj:${project.id}`, targets: groupTargets });
        }
      }
    }

    const results: DreamRunResult[] = [];
    const maxBots = options?.maxBots ?? Infinity;
    let ranCount = 0;

    for (const group of groups) {
      if (ranCount >= maxBots) break;
      let isFirstInGroup = true;
      for (const target of group.targets) {
        if (ranCount >= maxBots) break;
        const state = store.getDreamState(target.bot.id);
        if (!options?.force && state.lastDreamAt && now - state.lastDreamAt < intervalMs) {
          continue;
        }
        const periodStart = options?.force
          ? null
          : state.lastDreamAt ?? now - intervalMs;
        const unprocessed = await collectUnprocessed(bb, store, target, periodStart);
        if (!options?.force) {
          if (unprocessed.length === 0) {
            results.push({
              botId: target.bot.id,
              botName: target.bot.name,
              status: "skipped",
              processedConversations: 0,
              summary: "Nothing to do — no activity in this dream period.",
            });
            continue;
          }
          const sig = meetsDreamSignificanceThreshold(unprocessed);
          if (!sig.ok) {
            results.push({
              botId: target.bot.id,
              botName: target.bot.name,
              status: "skipped",
              processedConversations: 0,
              summary: `Nothing to do — below significance threshold (${sig.totalNewTurns} turns, ${sig.totalNewUserTurns} user turns; need ${MIN_DREAM_NEW_TURNS}+ turns and ${MIN_DREAM_USER_TURNS}+ user turns).`,
            });
            continue;
          }
        }

        try {
          const bot =
            target.kind === "project" ? store.ensureProjectBot(target.project).bot : target.bot;
          // Supply same-project peer memories once at the start of the project group
          const peerMemories = isFirstInGroup
            ? sameProjectPeerMemoriesFor(store, target, projects)
            : [];
          const prompt = buildDreamPrompt(bot, unprocessed, {
            sameProjectPeerMemories: peerMemories,
          });

          // Clear context whenever entering a new project/scope group (never between bots in the same project)
          await runSingleDreamTurn(bb, store, rootBot, target, prompt, isFirstInGroup);
          isFirstInGroup = false;

          const seqUpdates: Record<string, number> = {};
          for (const c of unprocessed) seqUpdates[c.threadId] = c.maxSeq;
          const summary =
            unprocessed.length > 0
              ? `Processed ${unprocessed.length} conversation${unprocessed.length === 1 ? "" : "s"}.`
              : "Pruned stale memory.";

          store.updateDreamState(bot.id, {
            lastDreamAt: Date.now(),
            lastDreamSummary: summary,
            lastDreamError: null,
            processedThreadSeq: seqUpdates,
          });
          publish();

          results.push({
            botId: bot.id,
            botName: bot.name,
            status: "completed",
            processedConversations: unprocessed.length,
            summary,
          });
          ranCount++;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          store.updateDreamState(target.bot.id, { lastDreamError: message });
          publish();
          results.push({
            botId: target.bot.id,
            botName: target.bot.name,
            status: "error",
            processedConversations: 0,
            summary: message,
          });
        }
      }
    }

    return results;
  });
}

export async function runDreamSweep(
  bb: BbPluginApi,
  store: BotStore,
  publish: () => void,
): Promise<DreamRunResult[]> {
  return runAutomatedThreadsSweep(bb, store, publish);
}

// --- Per-Project Automated Threads Inspection, Execution & Sweep ---

export type AutomatedThreadProjectItemView = {
  definition: AutomatedThreadDefinition;
  runtime: AutomatedThreadRuntimeState;
  evaluation: AutomatedThreadEvaluation;
};

async function resolveExistingAutomatedThreadId(
  bb: BbPluginApi,
  store: BotStore,
  project: ProjectSummary,
  projBot: BotRecord,
  def: AutomatedThreadDefinition,
  runtime: AutomatedThreadRuntimeState,
): Promise<string | null> {
  if (runtime.threadId && (await isThreadAlive(bb, runtime.threadId))) {
    return runtime.threadId;
  }
  if (def.builtInId === "dream") {
    const { rootBot } = await resolveRootForTarget(bb, store, { kind: "project", bot: projBot, project });
    const existingDream = await ensureUsableRootDreamThread(bb, store, rootBot);
    if (existingDream) return existingDream;
  } else {
    // Check existing non-archived thread bots under this project matching name/role
    const lowerName = def.name.trim().toLowerCase();
    const lowerRole = def.role.trim().toLowerCase();
    const match = store
      .listThreadBotsForParent(projBot.id, { includeArchived: false, includeDream: false })
      .find(
        (b) =>
          b.name.toLowerCase() === lowerName ||
          (lowerRole && b.role.toLowerCase() === lowerRole),
      );
    if (match?.threadId && (await isThreadAlive(bb, match.threadId))) {
      return match.threadId;
    }
  }
  return null;
}

function hydrateRuntimeWithLegacyDream(
  store: BotStore,
  projBot: BotRecord,
  def: AutomatedThreadDefinition,
  runtime: AutomatedThreadRuntimeState,
  liveThreadId: string | null,
): AutomatedThreadRuntimeState {
  if (def.builtInId !== "dream") {
    return { ...runtime, threadId: liveThreadId ?? runtime.threadId };
  }
  const legacy = store.getDreamState(projBot.id);
  const lastSuccessAt = runtime.lastSuccessAt ?? legacy.lastDreamAt;
  const processedThreadSeq =
    Object.keys(runtime.processedThreadSeq).length > 0
      ? runtime.processedThreadSeq
      : { ...legacy.processedThreadSeq };
  return {
    ...runtime,
    threadId: liveThreadId ?? runtime.threadId,
    lastSuccessAt,
    lastSummary: runtime.lastSummary ?? legacy.lastDreamSummary,
    lastError: runtime.lastError ?? legacy.lastDreamError,
    processedThreadSeq,
  };
}

export async function inspectProjectAutomatedThreads(
  bb: BbPluginApi,
  store: BotStore,
  project: ProjectSummary,
  now: number = Date.now(),
): Promise<{
  projectId: string;
  projectName: string;
  botId: string;
  timezone: string;
  defaults: { providerId: string; model: string };
  items: AutomatedThreadProjectItemView[];
}> {
  const projBot = store.readProjectBot(project);
  const dreamConfig = store.getDreamConfig();
  const defaults = {
    providerId: dreamConfig.providerId,
    model: dreamConfig.model,
  };
  const defs = store.getProjectAutomatedDefinitions(project.id);
  const items: AutomatedThreadProjectItemView[] = [];

  for (const def of defs) {
    const rawRuntime = store.getAutomatedThreadState(project.id, def.id);
    const liveThreadId = await resolveExistingAutomatedThreadId(bb, store, project, projBot, def, rawRuntime);
    const runtime = hydrateRuntimeWithLegacyDream(store, projBot, def, rawRuntime, liveThreadId);

    let meaningfulUserTurns = 0;
    if (def.enabled && def.heartbeat) {
      const unprocessed = await collectUnprocessed(
        bb,
        store,
        { kind: "project", bot: projBot, project },
        runtime.lastSuccessAt,
        {
          processedThreadSeq: runtime.processedThreadSeq,
          excludeAutomation: def.activity.excludeAutomation,
        },
      );
      meaningfulUserTurns = unprocessed.reduce((sum, c) => sum + c.newUserTurns, 0);
    }

    const evaluation = evaluateAutomatedThread(def, runtime, {
      now,
      hasLiveThread: Boolean(liveThreadId),
      effectiveProviderId: def.providerId || defaults.providerId,
      effectiveModel: def.model || defaults.model,
      meaningfulUserTurns,
    });

    items.push({ definition: def, runtime, evaluation });
  }

  return {
    projectId: project.id,
    projectName: project.name,
    botId: projBot.id,
    timezone: systemTimezone(),
    defaults,
    items,
  };
}

function buildGenericHeartbeatPrompt(
  project: ProjectSummary,
  def: AutomatedThreadDefinition,
  unprocessed: UnprocessedConversation[],
): string {
  const blocks = unprocessed.length
    ? unprocessed
        .map((c) => {
          const lines = c.turns.map(
            (t) => `  - **${t.role}**: ${t.preview.replace(/\s+/g, " ").slice(0, MAX_PREVIEW_CHARS)}`,
          );
          return [`### Conversation: ${c.title} (${c.threadId}, ${c.newUserTurns} new user turns)`, ...lines].join("\n");
        })
        .join("\n\n")
    : "_No new human conversations since last check-in._";

  return [
    `[bb-automated-thread:${def.id}]`,
    `# Scheduled Check-in — ${def.name} (${project.name})`,
    "",
    def.heartbeatPrompt.trim() || "Review recent project activity and report anything actionable.",
    "",
    "## Recent Project Activity Since Last Success",
    blocks,
  ].join("\n");
}

async function createAutomatedThreadInstance(
  bb: BbPluginApi,
  store: BotStore,
  project: ProjectSummary,
  projBot: BotRecord,
  def: AutomatedThreadDefinition,
  providerId: string,
  model: string,
): Promise<string> {
  const visibility = def.hidden ? "hidden" : "visible";
  if (def.builtInId === "dream") {
    const { rootBot } = await resolveRootForTarget(bb, store, { kind: "project", bot: projBot, project });
    const existing = await ensureUsableRootDreamThread(bb, store, rootBot);
    if (existing) return existing;
    const personalProjectId = await getPersonalProjectId(bb);
    const spawned = await bb.sdk.threads.spawn({
      projectId: personalProjectId,
      ...(providerId ? { providerId } : {}),
      ...(model ? { model } : {}),
      visibility,
      environment: { type: "host", workspace: { type: "personal" } },
      title: `🌙 Dream · ${rootBot.name}`,
      prompt: `[bb-automated-thread:dream]\nInitialized Dream thread for ${rootBot.name}. Reply briefly with "Ready."`,
    } as Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0]);
    store.upsertDreamBot({ rootBotId: rootBot.id, rootName: rootBot.name, threadId: spawned.id });
    await bb.sdk.threads.update({ threadId: spawned.id, title: `🌙 Dream · ${rootBot.name}` }).catch(() => {});
    return spawned.id;
  }

  const trimmedName = def.name.trim();
  const rolePart = def.soul.trim() ? `\n\n${def.soul.trim()}` : "";
  const spawned = await bb.sdk.threads.spawn({
    projectId: project.id,
    ...(providerId ? { providerId } : {}),
    ...(model ? { model } : {}),
    visibility,
    environment: { type: "project-default" },
    title: trimmedName,
    prompt: `[bb-automated-thread:${def.id}]\nYou have been created as the **${trimmedName}** automated thread for ${project.name}.${rolePart}\n\nAcknowledge briefly that you are ready.`,
  } as Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0]);

  store.createThreadBot({
    parentId: projBot.id,
    threadId: spawned.id,
    name: trimmedName,
    role: def.role || trimmedName,
    icon: def.icon,
    soul: def.soul,
    export: def.export,
    childThreads: false,
    dream: "off",
    projectId: project.id,
    projectPath: projBot.projectPath,
  });
  return spawned.id;
}

export async function runAutomatedThreadAction(
  bb: BbPluginApi,
  store: BotStore,
  project: ProjectSummary,
  definitionId: string,
  action: "auto_create" | "heartbeat",
  publish: () => void,
  options?: { force?: boolean; now?: number },
): Promise<{ status: "completed" | "skipped" | "error"; threadId: string | null; summary: string }> {
  const now = options?.now ?? Date.now();
  const defs = store.getProjectAutomatedDefinitions(project.id);
  const def = defs.find((d) => d.id === definitionId);
  if (!def) {
    return { status: "error", threadId: null, summary: `Automated thread definition "${definitionId}" not found.` };
  }

  const { bot: projBot } = store.ensureProjectBot(project);
  const dreamConfig = store.getDreamConfig();
  const providerId = def.providerId || dreamConfig.providerId;
  const model = def.model || dreamConfig.model;
  const rawRuntime = store.getAutomatedThreadState(project.id, def.id);
  const liveThreadId = await resolveExistingAutomatedThreadId(bb, store, project, projBot, def, rawRuntime);
  const runtime = hydrateRuntimeWithLegacyDream(store, projBot, def, rawRuntime, liveThreadId);

  if (action === "auto_create") {
    if (liveThreadId) {
      store.updateAutomatedThreadState(project.id, def.id, { threadId: liveThreadId });
      return { status: "skipped", threadId: liveThreadId, summary: "Thread already exists." };
    }
    if (!options?.force && (!def.enabled || !def.autoCreate)) {
      return { status: "skipped", threadId: null, summary: "Auto-create is off." };
    }
    const runId = randomUUID();
    if (!store.acquireAutomatedThreadLease(project.id, def.id, runId, DEFAULT_LEASE_MS, now)) {
      return { status: "skipped", threadId: null, summary: "A run is already in progress." };
    }
    try {
      const createdId = await createAutomatedThreadInstance(bb, store, project, projBot, def, providerId, model);
      store.updateAutomatedThreadState(project.id, def.id, {
        threadId: createdId,
        lastError: null,
      });
      publish();
      return { status: "completed", threadId: createdId, summary: `Created ${def.name} thread.` };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failures = runtime.consecutiveFailures + 1;
      store.updateAutomatedThreadState(project.id, def.id, {
        lastError: message,
        consecutiveFailures: failures,
        backoffUntil: now + computeBackoffMs(failures),
      });
      publish();
      return { status: "error", threadId: null, summary: message };
    } finally {
      store.releaseAutomatedThreadLease(project.id, def.id, runId);
    }
  }

  // Heartbeat action
  const unprocessed = await collectUnprocessed(
    bb,
    store,
    { kind: "project", bot: projBot, project },
    options?.force ? null : runtime.lastSuccessAt,
    {
      processedThreadSeq: runtime.processedThreadSeq,
      excludeAutomation: def.activity.excludeAutomation,
    },
  );
  const meaningfulUserTurns = unprocessed.reduce((sum, c) => sum + c.newUserTurns, 0);

  const evaluation = evaluateAutomatedThread(def, runtime, {
    now,
    hasLiveThread: Boolean(liveThreadId),
    effectiveProviderId: providerId,
    effectiveModel: model,
    meaningfulUserTurns,
  });

  if (!options?.force && !evaluation.heartbeatDue) {
    return {
      status: "skipped",
      threadId: liveThreadId,
      summary: evaluation.skipReason ?? "Heartbeat not due.",
    };
  }

  if (!providerId || !model) {
    return {
      status: "error",
      threadId: liveThreadId,
      summary: "Choose a provider and model first.",
    };
  }

  if (!liveThreadId && !def.autoCreate && !options?.force) {
    return {
      status: "skipped",
      threadId: null,
      summary: "Auto-create is off and no thread exists yet.",
    };
  }

  const runId = randomUUID();
  if (!store.acquireAutomatedThreadLease(project.id, def.id, runId, DEFAULT_LEASE_MS, now)) {
    return { status: "skipped", threadId: liveThreadId, summary: "A run is already in progress." };
  }

  try {
    let targetThreadId = liveThreadId;
    if (def.builtInId === "dream") {
      const { rootBot, projects } = await resolveRootForTarget(bb, store, {
        kind: "project",
        bot: projBot,
        project,
      });
      const peerMemories = sameProjectPeerMemoriesFor(store, { kind: "project", bot: projBot, project }, projects);
      const prompt = buildDreamPrompt(projBot, unprocessed, { sameProjectPeerMemories: peerMemories, now });
      targetThreadId = await runSingleDreamTurn(
        bb,
        store,
        rootBot,
        { kind: "project", bot: projBot, project },
        prompt,
        true,
        { providerId, model, hidden: def.hidden },
      );
    } else {
      if (!targetThreadId) {
        targetThreadId = await createAutomatedThreadInstance(bb, store, project, projBot, def, providerId, model);
      }
      const prompt = buildGenericHeartbeatPrompt(project, def, unprocessed);
      await bb.sdk.threads.send({
        threadId: targetThreadId,
        input: [{ type: "text", text: prompt, mentions: [] }],
        mode: "queue-if-active",
      });
      await bb.sdk.threads.wait({ threadId: targetThreadId, status: "idle", timeoutMs: 120_000 });
    }

    const seqUpdates: Record<string, number> = {};
    for (const c of unprocessed) seqUpdates[c.threadId] = c.maxSeq;
    const summary =
      unprocessed.length > 0
        ? `Processed ${unprocessed.length} conversation${unprocessed.length === 1 ? "" : "s"} (${meaningfulUserTurns} user turns).`
        : "Completed scheduled check-in.";

    const completedAt = Date.now();
    store.updateAutomatedThreadState(project.id, def.id, {
      threadId: targetThreadId,
      lastSuccessAt: completedAt,
      lastWindowKey: evaluation.windowKey,
      lastSummary: summary,
      lastError: null,
      consecutiveFailures: 0,
      backoffUntil: null,
      processedThreadSeq: seqUpdates,
    });
    if (def.builtInId === "dream") {
      store.updateDreamState(projBot.id, {
        lastDreamAt: completedAt,
        lastDreamSummary: summary,
        lastDreamError: null,
        processedThreadSeq: seqUpdates,
      });
    }
    publish();
    return { status: "completed", threadId: targetThreadId, summary };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failures = runtime.consecutiveFailures + 1;
    store.updateAutomatedThreadState(project.id, def.id, {
      lastError: message,
      consecutiveFailures: failures,
      backoffUntil: now + computeBackoffMs(failures),
    });
    if (def.builtInId === "dream") {
      store.updateDreamState(projBot.id, { lastDreamError: message });
    }
    publish();
    return { status: "error", threadId: liveThreadId, summary: message };
  } finally {
    store.releaseAutomatedThreadLease(project.id, def.id, runId);
  }
}

export async function runAutomatedThreadsSweep(
  bb: BbPluginApi,
  store: BotStore,
  publish: () => void,
  options?: { now?: number; maxRuns?: number },
): Promise<DreamRunResult[]> {
  const now = options?.now ?? Date.now();
  const maxRuns = options?.maxRuns ?? 4;
  const projects = await listStandardProjects(bb);
  const results: DreamRunResult[] = [];
  let executed = 0;

  for (const project of projects) {
    if (executed >= maxRuns) break;
    const defs = store.getProjectAutomatedDefinitions(project.id);
    const enabledDefs = defs.filter((d) => d.enabled && (d.autoCreate || d.heartbeat));
    if (enabledDefs.length === 0) continue;

    const inspected = await inspectProjectAutomatedThreads(bb, store, project, now);
    for (const item of inspected.items) {
      if (executed >= maxRuns) break;
      const { definition: def, evaluation } = item;
      if (!def.enabled) continue;

      if (evaluation.autoCreateDue && !evaluation.heartbeatDue) {
        const res = await runAutomatedThreadAction(bb, store, project, def.id, "auto_create", publish, {
          force: false,
          now,
        });
        results.push({
          botId: inspected.botId,
          botName: `${project.name} · ${def.name}`,
          status: res.status,
          processedConversations: 0,
          summary: res.summary,
        });
        if (res.status === "completed") executed++;
        continue;
      }

      if (evaluation.heartbeatDue) {
        const res = await runAutomatedThreadAction(bb, store, project, def.id, "heartbeat", publish, {
          force: false,
          now,
        });
        results.push({
          botId: inspected.botId,
          botName: `${project.name} · ${def.name}`,
          status: res.status,
          processedConversations: res.status === "completed" ? evaluation.meaningfulUserTurns : 0,
          summary: res.summary,
        });
        if (res.status === "completed") executed++;
      }
    }
  }

  return results;
}
