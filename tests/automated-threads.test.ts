import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BUILT_IN_AUTOMATED_THREADS,
  computeBackoffMs,
  emptyAutomatedRuntimeState,
  evaluateAutomatedThread,
  evaluateScheduleWindow,
  isMeaningfulHumanUserTurn,
  parseCronExpression,
  type AutomatedThreadDefinition,
} from "../lib/automated-threads";
import { createBotStore } from "../lib/bot-store";
import { runAutomatedThreadAction, runAutomatedThreadsSweep } from "../lib/dream-runner";
import { createProjectBotsServer } from "../server";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bb-auto-threads-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("automated-threads policy & scheduling", () => {
  it("defaults all built-in definitions (including Dream) to OFF for enabled, autoCreate, heartbeat, and hidden", () => {
    expect(BUILT_IN_AUTOMATED_THREADS.length).toBeGreaterThanOrEqual(6);
    for (const def of BUILT_IN_AUTOMATED_THREADS) {
      expect(def.enabled).toBe(false);
      expect(def.autoCreate).toBe(false);
      expect(def.heartbeat).toBe(false);
      expect(def.hidden).toBe(false);
      expect(def.schedule.mode).toBe("nightly");
      expect(def.schedule.localTime).toBe("02:00");
      expect(def.activity.minMeaningfulUserTurns).toBe(3);
      expect(def.activity.excludeAutomation).toBe(true);
    }
  });

  it("filters meaningful human user turns and excludes automation / bot-to-bot turns", () => {
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "Please refactor the scheduler" }, true)).toBe(true);
    expect(isMeaningfulHumanUserTurn({ role: "assistant", preview: "Done!" }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "   " }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "ok" }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "thanks" }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "lgtm" }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "sounds good!" }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "okay." }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "[bb message from thread:thr_123] status?" }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "[bot message] Reviewer approved" }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "**Bot message · Chief of Staff**" }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "# Dream Mode — Memory Consolidation" }, true)).toBe(false);
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "[bb-automated-thread:reviewer] check" }, true)).toBe(false);
    // When excludeAutomation is false, bot messages still count
    expect(isMeaningfulHumanUserTurn({ role: "user", preview: "[bot message] Reviewer approved" }, false)).toBe(true);
  });

  it("evaluates nightly local-time windows and prevents duplicate runs in the same window", () => {
    const schedule = {
      mode: "nightly" as const,
      localTime: "02:00",
      timezone: "UTC",
      intervalMinutes: 1440,
      cron: "0 2 * * *",
    };
    const beforeFire = Date.UTC(2026, 11, 20, 1, 30, 0);
    const rBefore = evaluateScheduleWindow(schedule, beforeFire, null, null);
    expect(rBefore.dueNow).toBe(false);
    expect(rBefore.nextRunAt).toBe(Date.UTC(2026, 11, 20, 2, 0, 0));

    const afterFire = Date.UTC(2026, 11, 20, 2, 15, 0);
    const rDue = evaluateScheduleWindow(schedule, afterFire, null, null);
    expect(rDue.dueNow).toBe(true);
    expect(rDue.windowKey).toBe("nightly:2026-12-20@02:00");

    // Once that windowKey succeeded, must NOT re-fire until tomorrow 02:00
    const rAlready = evaluateScheduleWindow(schedule, afterFire + 30 * 60_000, afterFire, rDue.windowKey);
    expect(rAlready.dueNow).toBe(false);
    expect(rAlready.nextRunAt).toBe(Date.UTC(2026, 11, 21, 2, 0, 0));
    expect(rAlready.notDueReason).toContain("Already ran");

    // Enabling nightly 02:00 at 15:00 must stay scheduled for tomorrow 02:00 (never fire mid-afternoon)
    const afternoon = Date.UTC(2026, 11, 20, 15, 0, 0);
    const rAfternoon = evaluateScheduleWindow(schedule, afternoon, null, null, afternoon);
    expect(rAfternoon.dueNow).toBe(false);
    expect(rAfternoon.nextRunAt).toBe(Date.UTC(2026, 11, 21, 2, 0, 0));

    // Same for cron 0 2 * * * enabled at 15:00
    const cronAfternoon = evaluateScheduleWindow(
      { mode: "cron", localTime: "02:00", timezone: "UTC", intervalMinutes: 1440, cron: "0 2 * * *" },
      afternoon,
      null,
      null,
      afternoon,
    );
    expect(cronAfternoon.dueNow).toBe(false);
    expect(cronAfternoon.nextRunAt).toBe(Date.UTC(2026, 11, 21, 2, 0, 0));
  });

  it("parses 5-field cron expressions and rejects invalid cron", () => {
    expect(parseCronExpression("0 2 * * *")).not.toBeNull();
    expect(parseCronExpression("*/15 9-17 * * 1-5")).not.toBeNull();
    expect(parseCronExpression("not a cron")).toBeNull();
    const invalid = evaluateScheduleWindow(
      { mode: "cron", localTime: "02:00", timezone: "UTC", intervalMinutes: 60, cron: "bad cron" },
      Date.UTC(2026, 11, 20, 10, 0, 0),
      null,
      null,
    );
    expect(invalid.valid).toBe(false);
    expect(invalid.dueNow).toBe(false);
    expect(invalid.notDueReason).toContain("Invalid cron");
  });

  it("evaluates independent autoCreate, heartbeat, activity threshold, inFlight lease, and failure backoff", () => {
    const baseDream = BUILT_IN_AUTOMATED_THREADS.find((d) => d.id === "dream")!;
    const now = Date.UTC(2026, 11, 20, 2, 15, 0);
    const baseDef: AutomatedThreadDefinition = {
      ...baseDream,
      schedule: { ...baseDream.schedule, timezone: "UTC" },
    };

    // 1. Disabled by default
    const off = evaluateAutomatedThread(baseDef, emptyAutomatedRuntimeState(), {
      now,
      hasLiveThread: false,
      effectiveProviderId: "pi",
      effectiveModel: "m1",
      meaningfulUserTurns: 10,
    });
    expect(off.state).toBe("disabled");
    expect(off.autoCreateDue).toBe(false);
    expect(off.heartbeatDue).toBe(false);

    // 2. Enabled + autoCreate ON, heartbeat OFF -> autoCreateDue only
    const autoOnly = evaluateAutomatedThread(
      { ...baseDef, enabled: true, autoCreate: true, heartbeat: false },
      emptyAutomatedRuntimeState(),
      { now, hasLiveThread: false, effectiveProviderId: "pi", effectiveModel: "m1", meaningfulUserTurns: 0 },
    );
    expect(autoOnly.state).toBe("ready");
    expect(autoOnly.autoCreateDue).toBe(true);
    expect(autoOnly.heartbeatDue).toBe(false);

    // 3. Enabled + autoCreate OFF, heartbeat ON, no thread -> skipped with clear reason
    const noThread = evaluateAutomatedThread(
      { ...baseDef, enabled: true, autoCreate: false, heartbeat: true },
      emptyAutomatedRuntimeState(),
      { now, hasLiveThread: false, effectiveProviderId: "pi", effectiveModel: "m1", meaningfulUserTurns: 5 },
    );
    expect(noThread.state).toBe("skipped");
    expect(noThread.skipReason).toContain("Auto-create is off");
    expect(noThread.heartbeatDue).toBe(false);

    // 4. Below >=3 meaningful user turns -> skipped with exact count
    const lowActivity = evaluateAutomatedThread(
      { ...baseDef, enabled: true, autoCreate: false, heartbeat: true },
      emptyAutomatedRuntimeState(),
      { now, hasLiveThread: true, effectiveProviderId: "pi", effectiveModel: "m1", meaningfulUserTurns: 2 },
    );
    expect(lowActivity.state).toBe("skipped");
    expect(lowActivity.skipReason).toContain("Needs 3");
    expect(lowActivity.skipReason).toContain("currently 2");

    // 5. Meets >=3 user turns in nightly window -> ready!
    const ready = evaluateAutomatedThread(
      { ...baseDef, enabled: true, autoCreate: false, heartbeat: true },
      emptyAutomatedRuntimeState(),
      { now, hasLiveThread: true, effectiveProviderId: "pi", effectiveModel: "m1", meaningfulUserTurns: 3 },
    );
    expect(ready.state).toBe("ready");
    expect(ready.heartbeatDue).toBe(true);
    expect(ready.skipReason).toBeNull();

    // 6. Active in-flight lease -> running (prevents overlap/restart loop)
    const running = evaluateAutomatedThread(
      { ...baseDef, enabled: true, autoCreate: true, heartbeat: true },
      { ...emptyAutomatedRuntimeState(), inFlight: { runId: "r1", startedAt: now - 10_000, leaseExpiresAt: now + 60_000 } },
      { now, hasLiveThread: true, effectiveProviderId: "pi", effectiveModel: "m1", meaningfulUserTurns: 10 },
    );
    expect(running.state).toBe("running");
    expect(running.heartbeatDue).toBe(false);

    // 7. Failure backoff -> error_backoff
    expect(computeBackoffMs(1)).toBe(30 * 60_000);
    expect(computeBackoffMs(2)).toBe(60 * 60_000);
    expect(computeBackoffMs(10)).toBe(12 * 60 * 60_000);
    const backedOff = evaluateAutomatedThread(
      { ...baseDef, enabled: true, autoCreate: false, heartbeat: true },
      { ...emptyAutomatedRuntimeState(), consecutiveFailures: 2, backoffUntil: now + 20 * 60_000, lastError: "Provider 503" },
      { now, hasLiveThread: true, effectiveProviderId: "pi", effectiveModel: "m1", meaningfulUserTurns: 10 },
    );
    expect(backedOff.state).toBe("error_backoff");
    expect(backedOff.heartbeatDue).toBe(false);
    expect(backedOff.skipReason).toContain("Provider 503");
  });
});

describe("migration, persistence, and OFF-by-default guarantees", () => {
  it("migrates legacy pre-v2 .state.json to turn OFF global Dream while preserving provider/model, dreamState, and existing bot files", () => {
    const dir = makeTempDir();
    // Write a legacy project bot with omitted `dream` frontmatter (implicit legacy default!)
    writeFileSync(
      join(dir, "legacy_project.md"),
      "---\nid: projbot_legacy\nkind: project\nname: Legacy\nrole: Project Bot\ncolor: \"#6366f1\"\nshape: orb\nexpression: happy\nmotion: calm\nsoul: hi\ncreatedAt: 1\nupdatedAt: 1\n---\n\n## Facts\n- Existing memory [2026-12-01 | high]\n",
      "utf8",
    );
    // Write a pre-v2 .state.json with dreamConfig.enabled: true
    writeFileSync(
      join(dir, ".state.json"),
      JSON.stringify({
        threadBindings: { thr_existing: "dreambot_abc" },
        lastViewed: {},
        lastUsedAt: {},
        pinnedBotIds: ["projbot_legacy"],
        settledBotIds: [],
        settledThreads: {},
        threadOrder: {},
        specialThreads: {},
        dreamConfig: { enabled: true, providerId: "pi", model: "claude-sonnet-4-5", intervalMinutes: 180 },
        dreamThreadId: null,
        legacyDreamThreadId: null,
        dreamState: {
          projbot_legacy: {
            lastDreamAt: 1700000000000,
            lastDreamSummary: "Processed 1 conversation.",
            lastDreamError: null,
            processedThreadSeq: { thr_1: 12 },
          },
        },
      }),
      "utf8",
    );

    const store = createBotStore(dir);
    // Backup created
    expect(existsSync(join(dir, ".state.v2.bak.json"))).toBe(true);
    // Global dreamConfig.enabled turned OFF, but providerId/model preserved
    expect(store.getDreamConfig()).toEqual({
      enabled: false,
      providerId: "pi",
      model: "claude-sonnet-4-5",
      intervalMinutes: 180,
    });
    // Existing dreamState & bindings & pins preserved
    expect(store.getDreamState("projbot_legacy").lastDreamAt).toBe(1700000000000);
    expect(store.threadBinding("thr_existing")).toBe("dreambot_abc");
    expect(store.pinnedBotIds()).toContain("projbot_legacy");

    // Per-project automated definitions default OFF
    const defs = store.getProjectAutomatedDefinitions("proj_legacy");
    expect(defs.every((d) => !d.enabled && !d.autoCreate && !d.heartbeat)).toBe(true);

    // Explicit user choice survives subsequent store reload
    const dreamDef = defs.find((d) => d.id === "dream")!;
    store.saveProjectAutomatedDefinition("proj_legacy", {
      ...dreamDef,
      enabled: true,
      heartbeat: true,
    });
    const reloadedStore = createBotStore(dir);
    const reloadedDream = reloadedStore.getProjectAutomatedDefinitions("proj_legacy").find((d) => d.id === "dream")!;
    expect(reloadedDream.enabled).toBe(true);
    expect(reloadedDream.heartbeat).toBe(true);
    expect(reloadedDream.autoCreate).toBe(false);
  });

  it("persists activeDreamSessions across store restarts and blocks writing to systemRole=dream bots", async () => {
    const dir = makeTempDir();
    const store1 = createBotStore(dir);
    store1.registerDreamSession("thr_dream_1", { botId: "projbot_123", kind: "project", projectId: "proj_1" });

    // Simulate plugin reload (fresh store instance)
    const store2 = createBotStore(dir);
    expect(store2.getDreamSession("thr_dream_1")).toEqual({
      botId: "projbot_123",
      kind: "project",
      projectId: "proj_1",
    });

    // In-memory TTL enforcement: expired session returns null without reload
    store2.registerDreamSession("thr_dream_ttl", { botId: "projbot_123", kind: "project", projectId: "proj_1" }, -1);
    expect(store2.getDreamSession("thr_dream_ttl")).toBeNull();

    // Server-level guard: update_memory_state must refuse to write to a dream bot file when no session is active
    const personal = {
      id: "proj_personal",
      name: "Personal",
      kind: "personal" as const,
      gitRemoteUrl: null,
      createdAt: 1,
      updatedAt: 1,
      sources: [],
    };
    const orphanThread = makeThreadResponse({
      id: "thr_dream_orphan",
      projectId: "proj_personal",
      title: "🌙 Dream",
      status: "idle",
    });
    const host = createFakePluginHost({
      pluginId: "bb-project-bots",
      agentSkillIds: ["project-bots", "inbox"],
      sdk: {
        projects: {
          list: async () => [personal],
          get: async () => personal,
        },
        hosts: { list: async () => [] },
        threads: {
          list: async () => [orphanThread],
          get: async () => orphanThread,
        },
      },
    });
    await createProjectBotsServer({ rootDir: dir })(host.bb);
    store2.upsertDreamBot({ rootBotId: "projbot_123", rootName: "Alpha", threadId: "thr_dream_orphan" });
    await expect(
      host.harness.behavior.callAgentTool(
        "update_memory_state",
        { action: "fact", text: "Should never land in dreambot" },
        { threadId: "thr_dream_orphan" },
      ),
    ).rejects.toThrow(/Refusing to write memory to a Dream bot file/i);
  });

  it("runs end-to-end automated thread sweep: OFF by default, independent autoCreate, activity gating, custom definitions, and failure backoff", async () => {
    const dir = makeTempDir();
    const projPath = join(dir, "repo-alpha");
    mkdirSync(projPath, { recursive: true });

    let nextSpawn = 1;
    const spawnedThreads: Array<{ id: string; visibility?: string; title?: string }> = [];
    const sentTurns: Array<{ threadId: string; text: string }> = [];
    let failNextSend = false;

    const personal: Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["get"]>> = {
      id: "proj_personal",
      name: "Personal",
      kind: "personal",
      gitRemoteUrl: null,
      createdAt: 1,
      updatedAt: 1,
      sources: [],
    };
    const alpha: Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["get"]>> = {
      id: "proj_alpha",
      name: "Alpha",
      kind: "standard",
      gitRemoteUrl: null,
      createdAt: 1,
      updatedAt: 1,
      sources: [
        {
          id: "src_1",
          projectId: "proj_alpha",
          hostId: "host_1",
          path: projPath,
          type: "local_path",
          isDefault: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    };

    const threads = new Map<string, ReturnType<typeof makeThreadResponse>>([
      [
        "thr_human_1",
        makeThreadResponse({
          id: "thr_human_1",
          projectId: "proj_alpha",
          title: "Feature work",
          status: "idle",
          visibility: "visible",
          updatedAt: Date.UTC(2026, 11, 20, 1, 0, 0),
        }),
      ],
    ]);

    const outlines = new Map<string, { maxSeq: number; items: Array<{ id: string; role: "user" | "assistant"; preview: string; attachmentSummary: null }> }>([
      [
        "thr_human_1",
        {
          maxSeq: 8,
          items: [
            { id: "m1", role: "user", preview: "[bot message] automated ping", attachmentSummary: null },
            { id: "m2", role: "user", preview: "Implement automated thread settings", attachmentSummary: null },
            { id: "m3", role: "assistant", preview: "Working on it", attachmentSummary: null },
            { id: "m4", role: "user", preview: "Add nightly local time scheduling", attachmentSummary: null },
            { id: "m5", role: "assistant", preview: "Added", attachmentSummary: null },
            { id: "m6", role: "user", preview: "Exclude automation turns from activity count", attachmentSummary: null },
          ],
        },
      ],
    ]);

    const host = createFakePluginHost({
      pluginId: "bb-project-bots",
      agentSkillIds: ["project-bots", "inbox"],
      sdk: {
        projects: {
          list: async (args) => (args?.includePersonal ? [alpha, personal] : [alpha]),
          get: async ({ projectId }) => (projectId === "proj_alpha" ? alpha : personal),
        },
        hosts: {
          list: async () => [{ id: "host_1", name: "Local", status: "connected" }],
        },
        threads: {
          list: vi.fn(async () => [...threads.values()]),
          get: vi.fn(async ({ threadId }: { threadId: string }) => {
            const t = threads.get(threadId);
            if (!t) throw new Error(`Missing thread ${threadId}`);
            return t;
          }),
          conversationOutline: vi.fn(async ({ threadId }: { threadId: string }) => outlines.get(threadId) ?? { items: [], maxSeq: 0 }),
          spawn: vi.fn(async (args: { projectId: string; visibility?: string; title?: string }) => {
            const id = `thr_auto_${nextSpawn++}`;
            spawnedThreads.push({ id, visibility: args.visibility, title: args.title });
            const created = makeThreadResponse({
              id,
              projectId: args.projectId,
              title: args.title ?? id,
              status: "idle",
              visibility: (args.visibility as "visible" | "hidden" | undefined) ?? "visible",
              updatedAt: Date.now(),
            });
            threads.set(id, created);
            return created;
          }),
          send: vi.fn(async (args: { threadId: string; input?: ReadonlyArray<{ type: string; text?: string }> }) => {
            if (failNextSend) throw new Error("Provider 503 overloaded");
            const txt = args.input?.map((b) => ("text" in b && typeof b.text === "string" ? b.text : "")).join("\n") ?? "";
            sentTurns.push({ threadId: args.threadId, text: txt });
            return { ok: true as const, delivery: "sent" as const };
          }),
          wait: vi.fn(async ({ threadId }: { threadId: string }) => ({
            matched: true as const,
            target: { kind: "status" as const, status: "idle" as const },
            threadId,
            status: "idle" as const,
          })),
          clearContext: vi.fn(async () => ({ ok: true as const })),
          update: vi.fn(async () => ({ ok: true as const })),
        },
      },
    });
    await createProjectBotsServer({ rootDir: dir })(host.bb);

    // 1. Default view: everything is OFF
    const initialView = (await host.harness.behavior.callRpc("automated_threads_get", {
      projectId: "proj_alpha",
    })) as any;
    expect(initialView.items.every((i: any) => !i.definition.enabled && i.evaluation.state === "disabled")).toBe(true);

    // 2. Save a custom hidden automated thread with autoCreate ON and heartbeat OFF
    const customDef: AutomatedThreadDefinition = {
      id: "custom_audit",
      isCustom: true,
      name: "Nightly Audit",
      role: "Auditor",
      icon: "wrench",
      color: "#06b6d4",
      enabled: true,
      autoCreate: true,
      heartbeat: false,
      hidden: true,
      providerId: "pi",
      model: "claude-sonnet-4-5",
      schedule: { mode: "interval", localTime: "02:00", timezone: "UTC", intervalMinutes: 1440, cron: "0 2 * * *" },
      activity: { minMeaningfulUserTurns: 3, excludeAutomation: true },
      soul: "Audit nightly.",
      heartbeatPrompt: "Run audit.",
    };
    const savedCustom = (await host.harness.behavior.callRpc("automated_threads_save", {
      projectId: "proj_alpha",
      definition: customDef,
    })) as any;
    expect(savedCustom.evaluation.autoCreateDue).toBe(true);
    expect(savedCustom.evaluation.heartbeatDue).toBe(false);

    // Run sweep -> should auto-create hidden thread, no heartbeat turn
    const store = createBotStore(dir);
    const now = Date.now();
    const sweep1 = await runAutomatedThreadsSweep(host.bb, store, () => {}, { now });
    expect(sweep1.length).toBe(1);
    expect(sweep1[0]!.status).toBe("completed");
    expect(spawnedThreads).toHaveLength(1);
    expect(spawnedThreads[0]!.visibility).toBe("hidden");
    expect(sentTurns).toHaveLength(0);

    // Second sweep -> no duplicate thread created!
    const sweep2 = await runAutomatedThreadsSweep(host.bb, store, () => {}, { now: now + 60_000 });
    expect(sweep2).toHaveLength(0);
    expect(spawnedThreads).toHaveLength(1);

    // 3. Now enable heartbeat on custom_audit and simulate failure -> must back off & preserve lastSuccessAt
    await host.harness.behavior.callRpc("automated_threads_save", {
      projectId: "proj_alpha",
      definition: { ...customDef, heartbeat: true },
    });
    failNextSend = true;
    const sweepFail = await runAutomatedThreadsSweep(host.bb, store, () => {}, { now });
    expect(sweepFail[0]!.status).toBe("error");
    const afterFailView = (await host.harness.behavior.callRpc("automated_threads_get", {
      projectId: "proj_alpha",
    })) as any;
    const customAfterFail = afterFailView.items.find((i: any) => i.definition.id === "custom_audit");
    expect(customAfterFail.runtime.lastSuccessAt).toBeNull();
    expect(customAfterFail.runtime.consecutiveFailures).toBe(1);
    expect(customAfterFail.evaluation.state).toBe("error_backoff");

    // Immediate next sweep must NOT retry during backoff!
    failNextSend = false;
    const sweepDuringBackoff = await runAutomatedThreadsSweep(host.bb, store, () => {}, { now: now + 5 * 60_000 });
    expect(sweepDuringBackoff).toHaveLength(0);

    // After backoff expires (35m later), sweep succeeds and advances lastSuccessAt & lastWindowKey
    const sweepRecover = await runAutomatedThreadsSweep(host.bb, store, () => {}, { now: now + 35 * 60_000 });
    expect(sweepRecover[0]!.status).toBe("completed");
    expect(sentTurns).toHaveLength(1);

    // Subsequent sweep in same nightly window must NOT re-run
    const sweepSameWindow = await runAutomatedThreadsSweep(host.bb, store, () => {}, { now: now + 50 * 60_000 });
    expect(sweepSameWindow).toHaveLength(0);

    // 4. Delete custom definition works, deleting built-in Dream fails
    await host.harness.behavior.callRpc("automated_threads_delete", {
      projectId: "proj_alpha",
      definitionId: "custom_audit",
    });
    await expect(
      host.harness.behavior.callRpc("automated_threads_delete", {
        projectId: "proj_alpha",
        definitionId: "dream",
      }),
    ).rejects.toThrow(/Built-in/i);
  });

  it("serializes concurrent Dream runs for two projects under one Coordinator root without clobbering activeDreamSessions", async () => {
    const dir = makeTempDir();
    const pathA = join(dir, "repo-a");
    const pathB = join(dir, "repo-b");
    mkdirSync(pathA, { recursive: true });
    mkdirSync(pathB, { recursive: true });

    const personal: Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["get"]>> = {
      id: "proj_personal",
      name: "Personal",
      kind: "personal",
      gitRemoteUrl: null,
      createdAt: 1,
      updatedAt: 1,
      sources: [],
    };
    const projA: Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["get"]>> = {
      id: "proj_a",
      name: "ProjA",
      kind: "standard",
      gitRemoteUrl: null,
      createdAt: 1,
      updatedAt: 1,
      sources: [{ id: "src_a", projectId: "proj_a", hostId: "h1", path: pathA, type: "local_path", isDefault: true, createdAt: 1, updatedAt: 1 }],
    };
    const projB: Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["get"]>> = {
      id: "proj_b",
      name: "ProjB",
      kind: "standard",
      gitRemoteUrl: null,
      createdAt: 1,
      updatedAt: 1,
      sources: [{ id: "src_b", projectId: "proj_b", hostId: "h1", path: pathB, type: "local_path", isDefault: true, createdAt: 1, updatedAt: 1 }],
    };

    const sharedDreamThread = makeThreadResponse({
      id: "thr_shared_dream",
      projectId: "proj_personal",
      title: "🌙 Dream · Chief",
      status: "idle",
    });

    const store = createBotStore(dir);
    const coord = store.createCoordinatorBot({
      name: "Chief",
      role: "Coordinator",
      avatar: { color: "#6366f1", shape: "round", expression: "happy", motion: "calm" },
    });
    const botA = store.updateProjectBot(projA, { parentId: coord.id });
    const botB = store.updateProjectBot(projB, { parentId: coord.id });
    store.upsertDreamBot({ rootBotId: coord.id, rootName: coord.name, threadId: sharedDreamThread.id });
    store.setDreamConfig({ enabled: false, providerId: "pi", model: "m1", intervalMinutes: 60 });

    const observedSessionTargets: Array<{ phase: string; targetBotId: string | null }> = [];
    let activeTurnCount = 0;
    let maxConcurrentTurns = 0;

    const host = createFakePluginHost({
      pluginId: "bb-project-bots",
      agentSkillIds: ["project-bots", "inbox"],
      sdk: {
        projects: {
          list: async (args) => (args?.includePersonal ? [projA, projB, personal] : [projA, projB]),
          get: async ({ projectId }) => [projA, projB, personal].find((p) => p.id === projectId)!,
        },
        hosts: { list: async () => [] },
        threads: {
          list: async () => [sharedDreamThread],
          get: async () => sharedDreamThread,
          conversationOutline: async () => ({ items: [], maxSeq: 0 }),
          clearContext: vi.fn(async () => ({ ok: true as const })),
          send: vi.fn(async () => {
            activeTurnCount++;
            maxConcurrentTurns = Math.max(maxConcurrentTurns, activeTurnCount);
            observedSessionTargets.push({
              phase: "send",
              targetBotId: store.getDreamSession(sharedDreamThread.id)?.botId ?? null,
            });
            return { ok: true as const, delivery: "sent" as const };
          }),
          wait: vi.fn(async () => {
            await new Promise((r) => setTimeout(r, 25));
            observedSessionTargets.push({
              phase: "wait_end",
              targetBotId: store.getDreamSession(sharedDreamThread.id)?.botId ?? null,
            });
            activeTurnCount--;
            return {
              matched: true as const,
              target: { kind: "status" as const, status: "idle" as const },
              threadId: sharedDreamThread.id,
              status: "idle" as const,
            };
          }),
        },
      },
    });

    const [resA, resB] = await Promise.all([
      runAutomatedThreadAction(host.bb, store, projA, "dream", "heartbeat", () => {}, { force: true, now: 1700000000000 }),
      runAutomatedThreadAction(host.bb, store, projB, "dream", "heartbeat", () => {}, { force: true, now: 1700000000000 }),
    ]);

    expect(resA.status).toBe("completed");
    expect(resB.status).toBe("completed");
    // Strictly serialized: never more than 1 turn in flight on the shared root Dream thread
    expect(maxConcurrentTurns).toBe(1);
    // Each turn's send and wait_end saw the exact same target bot (no clobbering)
    expect(observedSessionTargets).toEqual([
      { phase: "send", targetBotId: botA.id },
      { phase: "wait_end", targetBotId: botA.id },
      { phase: "send", targetBotId: botB.id },
      { phase: "wait_end", targetBotId: botB.id },
    ]);
    // Clock consistency: completedAt uses options.now
    expect(store.getAutomatedThreadState(projA.id, "dream").lastSuccessAt).toBe(1700000000000);
    expect(store.getAutomatedThreadState(projB.id, "dream").lastSuccessAt).toBe(1700000000000);
  });

  it("defaults Dream to enabled (heartbeat on, autoCreate off) when a live Dream thread already exists, and respects explicit disable", async () => {
    const dir = makeTempDir();
    const repoPath = join(dir, "repo-existing-dream");
    mkdirSync(repoPath, { recursive: true });
    const personal: Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["get"]>> = {
      id: "proj_personal",
      name: "Personal",
      kind: "personal",
      gitRemoteUrl: null,
      createdAt: 1,
      updatedAt: 1,
      sources: [],
    };
    const proj: Awaited<ReturnType<BbPluginApi["sdk"]["projects"]["get"]>> = {
      id: "proj_with_dream",
      name: "WithDream",
      kind: "standard",
      gitRemoteUrl: null,
      createdAt: 1,
      updatedAt: 1,
      sources: [{ id: "src_d", projectId: "proj_with_dream", hostId: "h1", path: repoPath, type: "local_path", isDefault: true, createdAt: 1, updatedAt: 1 }],
    };
    const liveDream = makeThreadResponse({
      id: "thr_existing_dream",
      projectId: "proj_personal",
      title: "🌙 Dream · WithDream",
      status: "idle",
    });

    const store = createBotStore(dir);
    const { bot } = store.ensureProjectBot(proj);
    store.upsertDreamBot({ rootBotId: bot.id, rootName: bot.name, threadId: liveDream.id });

    const host = createFakePluginHost({
      pluginId: "bb-project-bots",
      agentSkillIds: ["project-bots", "inbox"],
      sdk: {
        projects: {
          list: async (args) => (args?.includePersonal ? [proj, personal] : [proj]),
          get: async ({ projectId }) => (projectId === proj.id ? proj : personal),
        },
        hosts: { list: async () => [] },
        threads: {
          list: async () => [liveDream],
          get: async () => liveDream,
          conversationOutline: async () => ({ items: [], maxSeq: 0 }),
          update: vi.fn(async () => ({ ok: true as const })),
        },
      },
    });
    await createProjectBotsServer({ rootDir: dir })(host.bb);

    // Existing live Dream thread with no explicit override -> enabled=true, heartbeat=true, autoCreate=false
    const view1 = (await host.harness.behavior.callRpc("automated_threads_get", { projectId: proj.id })) as any;
    const dream1 = view1.items.find((i: any) => i.definition.id === "dream");
    expect(dream1.runtime.threadId).toBe(liveDream.id);
    expect(dream1.definition.enabled).toBe(true);
    expect(dream1.definition.heartbeat).toBe(true);
    expect(dream1.definition.autoCreate).toBe(false);

    // Explicitly disabling it persists enabled=false and omits undefined keys
    const { export: _drop, ...dreamWithoutExport } = dream1.definition;
    const saved = (await host.harness.behavior.callRpc("automated_threads_save", {
      projectId: proj.id,
      definition: { ...dreamWithoutExport, enabled: false },
    })) as any;
    expect(saved.definition.enabled).toBe(false);
    expect("export" in saved.definition).toBe(false);
  });
});
