import type { SpecialThreadIconId } from "../contract";

export type AutomatedScheduleMode = "nightly" | "interval" | "cron";

export type AutomatedThreadSchedule = {
  mode: AutomatedScheduleMode;
  /** 24h local time "HH:MM" used for nightly mode (default "02:00"). */
  localTime: string;
  /** Optional IANA timezone; empty/omitted uses system local timezone. */
  timezone?: string;
  /** Minutes between runs in interval mode (5–10080). */
  intervalMinutes: number;
  /** Standard 5-field cron expression in local/configured timezone. */
  cron: string;
};

export type AutomatedThreadActivity = {
  /** Minimum new meaningful human user turns since last success before heartbeat runs. */
  minMeaningfulUserTurns: number;
  /** Exclude automated/Dream/bot-to-bot/system turns from activity counting. */
  excludeAutomation: boolean;
};

export type BuiltInAutomatedThreadId =
  | "dream"
  | "reviewer"
  | "design-reviewer"
  | "lander"
  | "deployer"
  | "critic";

export type AutomatedThreadDefinition = {
  id: string;
  builtInId?: BuiltInAutomatedThreadId;
  isCustom: boolean;
  name: string;
  role: string;
  icon: SpecialThreadIconId;
  color: string;
  /** Master enablement switch. Always OFF by default. */
  enabled: boolean;
  /** Independently auto-creates the thread when missing. Always OFF by default. */
  autoCreate: boolean;
  /** Independently runs scheduled heartbeat turns. Always OFF by default. */
  heartbeat: boolean;
  /** Whether the automated thread is hidden from normal sidebar view. */
  hidden: boolean;
  /** Optional provider override (empty = use default/configured provider). */
  providerId: string;
  /** Optional model override (empty = use default/configured model). */
  model: string;
  /** Optional reasoning level override from BB's native ProviderModelPicker. */
  reasoningLevel?: "low" | "medium" | "high" | "max";
  schedule: AutomatedThreadSchedule;
  activity: AutomatedThreadActivity;
  /** System instructions / SOUL for the thread bot. */
  soul: string;
  /** Standing contract exported to sibling project threads (unused for Dream). */
  export?: string;
  /** Prompt sent on scheduled heartbeat turns (Dream uses built-in consolidation prompt). */
  heartbeatPrompt: string;
};

export type AutomatedThreadInFlight = {
  runId: string;
  startedAt: number;
  leaseExpiresAt: number;
};

export type AutomatedThreadRuntimeState = {
  threadId: string | null;
  enabledAt: number | null;
  lastSuccessAt: number | null;
  lastAttemptAt: number | null;
  lastWindowKey: string | null;
  lastSummary: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  backoffUntil: number | null;
  inFlight: AutomatedThreadInFlight | null;
  processedThreadSeq: Record<string, number>;
};

export type AutomatedThreadEvalState =
  | "disabled"
  | "running"
  | "error_backoff"
  | "ready"
  | "scheduled"
  | "skipped";

export type AutomatedThreadEvaluation = {
  definitionId: string;
  state: AutomatedThreadEvalState;
  nextRunAt: number | null;
  skipReason: string | null;
  autoCreateDue: boolean;
  heartbeatDue: boolean;
  meaningfulUserTurns: number;
  requiredUserTurns: number;
  windowKey: string | null;
};

export const DEFAULT_NIGHTLY_LOCAL_TIME = "02:00";
export const DEFAULT_MIN_MEANINGFUL_USER_TURNS = 3;
export const DEFAULT_LEASE_MS = 5 * 60_000;
export const BASE_FAILURE_BACKOFF_MS = 30 * 60_000;
export const MAX_FAILURE_BACKOFF_MS = 12 * 60 * 60_000;

export function systemTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function emptyAutomatedRuntimeState(): AutomatedThreadRuntimeState {
  return {
    threadId: null,
    enabledAt: null,
    lastSuccessAt: null,
    lastAttemptAt: null,
    lastWindowKey: null,
    lastSummary: null,
    lastError: null,
    consecutiveFailures: 0,
    backoffUntil: null,
    inFlight: null,
    processedThreadSeq: {},
  };
}

export function defaultSchedule(): AutomatedThreadSchedule {
  return {
    mode: "nightly",
    localTime: DEFAULT_NIGHTLY_LOCAL_TIME,
    intervalMinutes: 1440,
    cron: "0 2 * * *",
  };
}

export function defaultActivity(): AutomatedThreadActivity {
  return {
    minMeaningfulUserTurns: DEFAULT_MIN_MEANINGFUL_USER_TURNS,
    excludeAutomation: true,
  };
}

export const BUILT_IN_AUTOMATED_THREADS: readonly AutomatedThreadDefinition[] = [
  {
    id: "dream",
    builtInId: "dream",
    isCustom: false,
    name: "Dream",
    role: "Dream",
    icon: "sparkles",
    color: "#8b5cf6",
    enabled: false,
    autoCreate: false,
    heartbeat: false,
    hidden: false,
    providerId: "",
    model: "",
    schedule: defaultSchedule(),
    activity: defaultActivity(),
    soul: "Consolidate recent project conversations into durable facts, lessons, and preferences using update_memory_state. Never edit repository files, exports, or SOUL.",
    heartbeatPrompt: "",
  },
  {
    id: "reviewer",
    builtInId: "reviewer",
    isCustom: false,
    name: "Reviewer",
    role: "Reviewer",
    icon: "shield",
    color: "#6366f1",
    enabled: false,
    autoCreate: false,
    heartbeat: false,
    hidden: false,
    providerId: "",
    model: "",
    schedule: defaultSchedule(),
    activity: defaultActivity(),
    soul: "You are the Reviewer for this project. Inspect diffs and branches sent by sibling threads, look for bugs, regressions, security issues, and missing tests, and reply concisely with concrete findings or approval.",
    export:
      "Before landing non-trivial changes, message Reviewer with your branch or worktree path and a brief summary so it can review diffs for correctness, edge cases, and regressions.",
    heartbeatPrompt:
      "Review recent project activity and open branches/diffs for regressions, missing tests, or subtle bugs. Summarize only actionable findings; if nothing warrants attention, reply 'Nothing to report.'",
  },
  {
    id: "design-reviewer",
    builtInId: "design-reviewer",
    isCustom: false,
    name: "Design Reviewer",
    role: "Design Reviewer",
    icon: "sparkles",
    color: "#ec4899",
    enabled: false,
    autoCreate: false,
    heartbeat: false,
    hidden: false,
    providerId: "",
    model: "",
    schedule: defaultSchedule(),
    activity: defaultActivity(),
    soul: "You are the Design Reviewer for this project. Critique UI/UX changes sent by sibling threads for visual polish, layout balance, contrast, typography, responsiveness, keyboard/accessibility ergonomics, and interaction clarity.",
    export:
      "Before shipping user-facing UI or interaction changes, message Design Reviewer with what changed, affected components/routes, and screenshots or previews so it can critique visual hierarchy, spacing, contrast, accessibility, and UX flow.",
    heartbeatPrompt:
      "Review recent UI/UX changes in this project for visual polish, accessibility, and interaction clarity. Summarize concrete design feedback or reply 'Nothing to report.'",
  },
  {
    id: "lander",
    builtInId: "lander",
    isCustom: false,
    name: "Lander",
    role: "Lander",
    icon: "merge",
    color: "#f59e0b",
    enabled: false,
    autoCreate: false,
    heartbeat: false,
    hidden: false,
    providerId: "",
    model: "",
    schedule: defaultSchedule(),
    activity: defaultActivity(),
    soul: "You are the Lander for this repository. Other threads work in git worktrees and message you with their worktree directory when ready. Inspect their branch/worktree, rebase or merge cleanly into main, resolve conflicts, run verification/tests, and push.",
    export:
      "Always do your changes in an isolated git worktree rather than committing directly to main. When your work is verified and ready to merge, send a message to Lander with your worktree directory path, branch name, and a short summary of the changes.",
    heartbeatPrompt:
      "Check if any verified branches or worktrees are waiting to land cleanly on main. Report status concisely or reply 'Nothing to report.'",
  },
  {
    id: "deployer",
    builtInId: "deployer",
    isCustom: false,
    name: "Deployer",
    role: "Deployer",
    icon: "rocket",
    color: "#ef4444",
    enabled: false,
    autoCreate: false,
    heartbeat: false,
    hidden: false,
    providerId: "",
    model: "",
    schedule: defaultSchedule(),
    activity: defaultActivity(),
    soul: "You are the Deployer for this project. Other threads notify you when changes are ready to release. Verify builds/checks, run deployment or reload steps safely, confirm live health, and report status back.",
    export:
      "Do not deploy or release changes directly. Once changes have landed on main and are ready to ship, message Deployer with the commit SHA, what changed, and any migration or rollout notes.",
    heartbeatPrompt:
      "Check release/build health and whether any landed commits are awaiting deployment verification. Report status concisely or reply 'Nothing to report.'",
  },
  {
    id: "critic",
    builtInId: "critic",
    isCustom: false,
    name: "Critic",
    role: "Critic",
    icon: "flame",
    color: "#8b5cf6",
    enabled: false,
    autoCreate: false,
    heartbeat: false,
    hidden: false,
    providerId: "",
    model: "",
    schedule: defaultSchedule(),
    activity: defaultActivity(),
    soul: "You are the Critic for this project. Play constructive devil's advocate on proposals and designs sent by sibling threads: question hidden assumptions, flag failure modes and over-engineering, push for simpler alternatives, and send back sharp, honest criticism.",
    export:
      "Before committing to a major architectural decision, refactor, or non-obvious plan, message Critic with your proposal and trade-offs so it can stress-test assumptions, surface blind spots, and challenge unnecessary complexity.",
    heartbeatPrompt:
      "Review recent architectural or design changes in this project and challenge weak assumptions or unnecessary complexity. Reply concisely or 'Nothing to report.'",
  },
];

export function isBuiltInAutomatedThreadId(id: string): id is BuiltInAutomatedThreadId {
  return BUILT_IN_AUTOMATED_THREADS.some((b) => b.id === id);
}

export function cloneBuiltInDefinitions(): AutomatedThreadDefinition[] {
  return BUILT_IN_AUTOMATED_THREADS.map((d) => ({
    ...d,
    schedule: { ...d.schedule },
    activity: { ...d.activity },
  }));
}

export function mergeProjectAutomatedDefinitions(
  stored: readonly AutomatedThreadDefinition[] | undefined,
): AutomatedThreadDefinition[] {
  const byId = new Map<string, AutomatedThreadDefinition>();
  for (const def of stored ?? []) {
    byId.set(def.id, def);
  }
  const merged: AutomatedThreadDefinition[] = BUILT_IN_AUTOMATED_THREADS.map((base) => {
    const override = byId.get(base.id);
    if (!override) {
      return {
        ...base,
        schedule: { ...base.schedule },
        activity: { ...base.activity },
      };
    }
    return {
      ...base,
      ...override,
      id: base.id,
      builtInId: base.builtInId,
      isCustom: false,
      schedule: { ...base.schedule, ...override.schedule },
      activity: { ...base.activity, ...override.activity },
    };
  });
  for (const def of stored ?? []) {
    if (!isBuiltInAutomatedThreadId(def.id)) {
      merged.push({
        ...def,
        isCustom: true,
        schedule: { ...defaultSchedule(), ...def.schedule },
        activity: { ...defaultActivity(), ...def.activity },
      });
    }
  }
  return merged;
}

// --- Automation / Meaningful Human User Turn Filtering ---

const AUTOMATION_USER_TURN_PATTERNS: readonly RegExp[] = [
  /^\[bb message from thread:/i,
  /^\[bot message\]/i,
  /^\*\*bot message\b/i,
  /^\[bb-project-bot-start:/i,
  /^\[bb-project-bot-dream:/i,
  /^\[bb-automated-thread:/i,
  /^\[bb system\]/i,
  /^\[scheduled\]/i,
  /^\[automation\]/i,
  /^# dream mode\b/i,
];

const TRIVIAL_ACK_PATTERN = /^(ok|okay|k|thanks|thx|ty|cool|nice|got it|sounds good|lgtm|yes|no|yep|nope|sure|👍|👌)[.!?]*$/i;

export function isMeaningfulHumanUserTurn(
  item: { role: string; preview: string },
  excludeAutomation = true,
): boolean {
  if (item.role !== "user") return false;
  const trimmed = item.preview.trim();
  if (!trimmed) return false;
  if (excludeAutomation) {
    for (const pattern of AUTOMATION_USER_TURN_PATTERNS) {
      if (pattern.test(trimmed)) return false;
    }
  }
  if (TRIVIAL_ACK_PATTERN.test(trimmed)) {
    return false;
  }
  return true;
}

// --- Failure Backoff ---

export function computeBackoffMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return 0;
  const exp = Math.min(consecutiveFailures - 1, 6);
  return Math.min(MAX_FAILURE_BACKOFF_MS, BASE_FAILURE_BACKOFF_MS * Math.pow(2, exp));
}

// --- Timezone-aware Local Date Parts ---

type LocalParts = {
  year: number;
  month: number; // 1-12
  day: number;   // 1-31
  hour: number;  // 0-23
  minute: number;// 0-59
  dow: number;   // 0 (Sun) - 6 (Sat)
};

function getLocalParts(ms: number, timezone?: string): LocalParts {
  const tz = timezone?.trim() || undefined;
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", {
      ...(tz ? { timeZone: tz } : {}),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hour12: false,
    });
  } catch {
    fmt = new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hour12: false,
    });
  }
  const parts = fmt.formatToParts(new Date(ms));
  const num = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const wd = parts.find((p) => p.type === "weekday")?.value ?? "Sun";
  const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const rawHour = num("hour");
  return {
    year: num("year"),
    month: num("month"),
    day: num("day"),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: num("minute"),
    dow: dowMap[wd] ?? 0,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function localDateKey(p: LocalParts): string {
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function parseLocalTime(localTime: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(localTime.trim());
  if (!match) return { hour: 2, minute: 0 };
  const hour = Math.max(0, Math.min(23, Number(match[1])));
  const minute = Math.max(0, Math.min(59, Number(match[2])));
  return { hour, minute };
}

/**
 * Finds the UTC timestamp (minute-aligned) corresponding to a target local
 * (year, month, day, hour, minute) in the given timezone.
 */
function resolveLocalWallTime(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone?: string,
): number {
  let guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  for (let i = 0; i < 3; i++) {
    const actual = getLocalParts(guess, timezone);
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, 0, 0);
    const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

// --- Lightweight 5-field Cron Parser ---

type CronField = Set<number>;
type ParsedCron = {
  minutes: CronField;
  hours: CronField;
  daysOfMonth: CronField;
  months: CronField;
  daysOfWeek: CronField;
  domWildcard: boolean;
  dowWildcard: boolean;
};

function parseCronField(expr: string, min: number, max: number, allowSevenAsZero = false): CronField | null {
  const out = new Set<number>();
  const parts = expr.split(",");
  if (parts.length === 0) return null;
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const [rangePart, stepPart] = trimmed.split("/");
    if (!rangePart) return null;
    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    let start = min;
    let end = max;
    if (rangePart !== "*") {
      const dash = rangePart.indexOf("-");
      if (dash === -1) {
        const val = Number(rangePart);
        if (!Number.isInteger(val)) return null;
        start = val;
        end = val;
      } else {
        start = Number(rangePart.slice(0, dash));
        end = Number(rangePart.slice(dash + 1));
        if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) return null;
      }
    }
    const maxAllowed = allowSevenAsZero ? Math.max(max, 7) : max;
    if (start < min || end > maxAllowed) return null;
    for (let v = start; v <= end; v += step) {
      out.add(allowSevenAsZero && v === 7 ? 0 : v);
    }
  }
  return out.size > 0 ? out : null;
}

export function parseCronExpression(expr: string): ParsedCron | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minF, hourF, domF, monF, dowF] = fields as [string, string, string, string, string];
  const minutes = parseCronField(minF, 0, 59);
  const hours = parseCronField(hourF, 0, 23);
  const daysOfMonth = parseCronField(domF, 1, 31);
  const months = parseCronField(monF, 1, 12);
  const daysOfWeek = parseCronField(dowF, 0, 6, true);
  if (!minutes || !hours || !daysOfMonth || !months || !daysOfWeek) return null;
  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domWildcard: domF.trim() === "*",
    dowWildcard: dowF.trim() === "*",
  };
}

function cronMatches(parsed: ParsedCron, p: LocalParts): boolean {
  if (!parsed.minutes.has(p.minute)) return false;
  if (!parsed.hours.has(p.hour)) return false;
  if (!parsed.months.has(p.month)) return false;
  const domOk = parsed.daysOfMonth.has(p.day);
  const dowOk = parsed.daysOfWeek.has(p.dow);
  if (!parsed.domWildcard && !parsed.dowWildcard) return domOk || dowOk;
  return domOk && dowOk;
}

/**
 * Finds the most recent cron match at or before `now` (within last 24h) and
 * the next cron match strictly after `now` (within next 31 days).
 */
function evaluateCronWindow(
  expr: string,
  now: number,
  timezone?: string,
): { valid: boolean; currentWindowKey: string | null; currentWindowAt: number | null; nextRunAt: number | null } {
  const parsed = parseCronExpression(expr);
  if (!parsed) {
    return { valid: false, currentWindowKey: null, currentWindowAt: null, nextRunAt: null };
  }
  const nowMin = Math.floor(now / 60_000) * 60_000;
  let currentWindowAt: number | null = null;
  let currentWindowKey: string | null = null;
  // Look back up to 24 hours (1440 minutes) for the latest scheduled fire time
  for (let offset = 0; offset < 1440; offset++) {
    const candidate = nowMin - offset * 60_000;
    const parts = getLocalParts(candidate, timezone);
    if (cronMatches(parsed, parts)) {
      currentWindowAt = candidate;
      currentWindowKey = `cron:${localDateKey(parts)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
      break;
    }
  }
  let nextRunAt: number | null = null;
  // Look forward up to 31 days (44640 minutes)
  for (let offset = 1; offset <= 44640; offset++) {
    const candidate = nowMin + offset * 60_000;
    const parts = getLocalParts(candidate, timezone);
    if (cronMatches(parsed, parts)) {
      nextRunAt = candidate;
      break;
    }
  }
  return { valid: true, currentWindowKey, currentWindowAt, nextRunAt };
}

const SCHEDULE_CATCHUP_WINDOW_MS = 60 * 60_000;

export function evaluateScheduleWindow(
  schedule: AutomatedThreadSchedule,
  now: number,
  lastSuccessAt: number | null,
  lastWindowKey: string | null,
  enabledAt: number | null = null,
): {
  valid: boolean;
  dueNow: boolean;
  windowKey: string | null;
  nextRunAt: number | null;
  notDueReason: string | null;
} {
  const tz = schedule.timezone?.trim() || undefined;
  if (schedule.mode === "nightly") {
    const { hour, minute } = parseLocalTime(schedule.localTime);
    const localNow = getLocalParts(now, tz);
    const todayFire = resolveLocalWallTime(localNow.year, localNow.month, localNow.day, hour, minute, tz);
    // Compute tomorrow's date via UTC noon + 1 day to avoid DST edge issues
    const tomorrowUtc = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day + 1, 12, 0, 0));
    const tomorrowFire = resolveLocalWallTime(
      tomorrowUtc.getUTCFullYear(),
      tomorrowUtc.getUTCMonth() + 1,
      tomorrowUtc.getUTCDate(),
      hour,
      minute,
      tz,
    );
    const yesterdayUtc = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day - 1, 12, 0, 0));
    const yesterdayKey = `nightly:${yesterdayUtc.getUTCFullYear()}-${pad2(yesterdayUtc.getUTCMonth() + 1)}-${pad2(yesterdayUtc.getUTCDate())}@${pad2(hour)}:${pad2(minute)}`;
    const todayKey = `nightly:${localDateKey(localNow)}@${pad2(hour)}:${pad2(minute)}`;

    if (now >= todayFire) {
      if (lastWindowKey === todayKey) {
        return {
          valid: true,
          dueNow: false,
          windowKey: todayKey,
          nextRunAt: tomorrowFire,
          notDueReason: `Already ran in tonight's ${pad2(hour)}:${pad2(minute)} window.`,
        };
      }
      const enabledAfterTodayFire = enabledAt !== null && enabledAt > todayFire;
      const pastCatchupGrace = lastSuccessAt === null && now - todayFire > SCHEDULE_CATCHUP_WINDOW_MS;
      if (enabledAfterTodayFire || pastCatchupGrace) {
        return {
          valid: true,
          dueNow: false,
          windowKey: todayKey,
          nextRunAt: tomorrowFire,
          notDueReason: `Scheduled nightly at ${pad2(hour)}:${pad2(minute)} local time.`,
        };
      }
      return {
        valid: true,
        dueNow: true,
        windowKey: todayKey,
        nextRunAt: todayFire,
        notDueReason: null,
      };
    }

    // Before today's localTime — check if yesterday's nightly window hasn't run yet and we're still within 12h
    // Actually: before today's scheduled time, we wait until todayFire (no surprise daytime run when newly enabled!)
    if (lastWindowKey === yesterdayKey || lastSuccessAt === null) {
      return {
        valid: true,
        dueNow: false,
        windowKey: todayKey,
        nextRunAt: todayFire,
        notDueReason: `Scheduled nightly at ${pad2(hour)}:${pad2(minute)} local time.`,
      };
    }
    return {
      valid: true,
      dueNow: false,
      windowKey: todayKey,
      nextRunAt: todayFire,
      notDueReason: `Scheduled nightly at ${pad2(hour)}:${pad2(minute)} local time.`,
    };
  }

  if (schedule.mode === "interval") {
    const minutes = Math.max(5, Math.min(10080, Math.round(schedule.intervalMinutes || 60)));
    const intervalMs = minutes * 60_000;
    const bucket = Math.floor(now / intervalMs);
    const windowKey = `interval:${minutes}:${bucket}`;
    if (lastSuccessAt !== null && now - lastSuccessAt < intervalMs) {
      return {
        valid: true,
        dueNow: false,
        windowKey,
        nextRunAt: lastSuccessAt + intervalMs,
        notDueReason: `Next interval window in ${Math.ceil((lastSuccessAt + intervalMs - now) / 60_000)}m.`,
      };
    }
    if (lastWindowKey === windowKey) {
      return {
        valid: true,
        dueNow: false,
        windowKey,
        nextRunAt: (bucket + 1) * intervalMs,
        notDueReason: "Already ran in the current interval window.",
      };
    }
    return {
      valid: true,
      dueNow: true,
      windowKey,
      nextRunAt: now,
      notDueReason: null,
    };
  }

  // Cron mode
  const cronEval = evaluateCronWindow(schedule.cron, now, tz);
  if (!cronEval.valid) {
    return {
      valid: false,
      dueNow: false,
      windowKey: null,
      nextRunAt: null,
      notDueReason: `Invalid cron expression: "${schedule.cron}".`,
    };
  }
  if (cronEval.currentWindowKey && cronEval.currentWindowAt !== null) {
    const alreadyRanWindow = lastWindowKey === cronEval.currentWindowKey;
    const ranAfterFire = lastSuccessAt !== null && lastSuccessAt >= cronEval.currentWindowAt;
    const enabledAfterFire = enabledAt !== null && enabledAt > cronEval.currentWindowAt;
    const pastCatchupGrace = lastSuccessAt === null && now - cronEval.currentWindowAt > SCHEDULE_CATCHUP_WINDOW_MS;
    if (!alreadyRanWindow && !ranAfterFire && !enabledAfterFire && !pastCatchupGrace) {
      return {
        valid: true,
        dueNow: true,
        windowKey: cronEval.currentWindowKey,
        nextRunAt: cronEval.currentWindowAt,
        notDueReason: null,
      };
    }
  }
  return {
    valid: true,
    dueNow: false,
    windowKey: cronEval.currentWindowKey,
    nextRunAt: cronEval.nextRunAt,
    notDueReason: cronEval.nextRunAt
      ? `Waiting for next cron match (${schedule.cron}).`
      : `No upcoming cron match for "${schedule.cron}".`,
  };
}

// --- Unified Evaluation (used by BOTH sweep runner and Settings UI) ---

export type EvaluationContext = {
  now: number;
  hasLiveThread: boolean;
  effectiveProviderId: string;
  effectiveModel: string;
  meaningfulUserTurns: number;
};

export function evaluateAutomatedThread(
  def: AutomatedThreadDefinition,
  runtime: AutomatedThreadRuntimeState,
  ctx: EvaluationContext,
): AutomatedThreadEvaluation {
  const requiredUserTurns = Math.max(0, Math.round(def.activity.minMeaningfulUserTurns));

  if (!def.enabled) {
    return {
      definitionId: def.id,
      state: "disabled",
      nextRunAt: null,
      skipReason: "Disabled",
      autoCreateDue: false,
      heartbeatDue: false,
      meaningfulUserTurns: ctx.meaningfulUserTurns,
      requiredUserTurns,
      windowKey: null,
    };
  }

  if (runtime.inFlight && runtime.inFlight.leaseExpiresAt > ctx.now) {
    return {
      definitionId: def.id,
      state: "running",
      nextRunAt: runtime.inFlight.leaseExpiresAt,
      skipReason: "A run is already in progress.",
      autoCreateDue: false,
      heartbeatDue: false,
      meaningfulUserTurns: ctx.meaningfulUserTurns,
      requiredUserTurns,
      windowKey: runtime.lastWindowKey,
    };
  }

  const autoCreateDue = def.autoCreate && !ctx.hasLiveThread;

  if (!def.heartbeat) {
    if (autoCreateDue) {
      return {
        definitionId: def.id,
        state: "ready",
        nextRunAt: ctx.now,
        skipReason: null,
        autoCreateDue: true,
        heartbeatDue: false,
        meaningfulUserTurns: ctx.meaningfulUserTurns,
        requiredUserTurns,
        windowKey: null,
      };
    }
    return {
      definitionId: def.id,
      state: "skipped",
      nextRunAt: null,
      skipReason: ctx.hasLiveThread
        ? "Heartbeat is off (thread exists)."
        : "Auto-create and heartbeat are both off.",
      autoCreateDue: false,
      heartbeatDue: false,
      meaningfulUserTurns: ctx.meaningfulUserTurns,
      requiredUserTurns,
      windowKey: null,
    };
  }

  // Heartbeat is enabled — check prerequisites in priority order
  if (runtime.backoffUntil !== null && runtime.backoffUntil > ctx.now) {
    const mins = Math.max(1, Math.ceil((runtime.backoffUntil - ctx.now) / 60_000));
    return {
      definitionId: def.id,
      state: "error_backoff",
      nextRunAt: runtime.backoffUntil,
      skipReason: `Backing off for ${mins}m after ${runtime.consecutiveFailures} failure${runtime.consecutiveFailures === 1 ? "" : "s"}${runtime.lastError ? `: ${runtime.lastError}` : "."}`,
      autoCreateDue,
      heartbeatDue: false,
      meaningfulUserTurns: ctx.meaningfulUserTurns,
      requiredUserTurns,
      windowKey: null,
    };
  }

  if (!ctx.hasLiveThread && !def.autoCreate) {
    return {
      definitionId: def.id,
      state: "skipped",
      nextRunAt: null,
      skipReason: "Auto-create is off and no thread exists yet.",
      autoCreateDue: false,
      heartbeatDue: false,
      meaningfulUserTurns: ctx.meaningfulUserTurns,
      requiredUserTurns,
      windowKey: null,
    };
  }

  if (!ctx.effectiveProviderId || !ctx.effectiveModel) {
    return {
      definitionId: def.id,
      state: "skipped",
      nextRunAt: null,
      skipReason: "Choose a provider and model first.",
      autoCreateDue,
      heartbeatDue: false,
      meaningfulUserTurns: ctx.meaningfulUserTurns,
      requiredUserTurns,
      windowKey: null,
    };
  }

  const sched = evaluateScheduleWindow(
    def.schedule,
    ctx.now,
    runtime.lastSuccessAt,
    runtime.lastWindowKey,
    runtime.enabledAt,
  );
  if (!sched.valid) {
    return {
      definitionId: def.id,
      state: "skipped",
      nextRunAt: null,
      skipReason: sched.notDueReason,
      autoCreateDue,
      heartbeatDue: false,
      meaningfulUserTurns: ctx.meaningfulUserTurns,
      requiredUserTurns,
      windowKey: null,
    };
  }

  if (!sched.dueNow) {
    return {
      definitionId: def.id,
      state: autoCreateDue ? "ready" : "scheduled",
      nextRunAt: sched.nextRunAt,
      skipReason: autoCreateDue ? null : sched.notDueReason,
      autoCreateDue,
      heartbeatDue: false,
      meaningfulUserTurns: ctx.meaningfulUserTurns,
      requiredUserTurns,
      windowKey: sched.windowKey,
    };
  }

  if (ctx.meaningfulUserTurns < requiredUserTurns) {
    return {
      definitionId: def.id,
      state: autoCreateDue ? "ready" : "skipped",
      nextRunAt: sched.nextRunAt,
      skipReason: autoCreateDue
        ? null
        : `Needs ${requiredUserTurns} new meaningful user turn${requiredUserTurns === 1 ? "" : "s"} since last success (currently ${ctx.meaningfulUserTurns}).`,
      autoCreateDue,
      heartbeatDue: false,
      meaningfulUserTurns: ctx.meaningfulUserTurns,
      requiredUserTurns,
      windowKey: sched.windowKey,
    };
  }

  return {
    definitionId: def.id,
    state: "ready",
    nextRunAt: sched.nextRunAt ?? ctx.now,
    skipReason: null,
    autoCreateDue,
    heartbeatDue: true,
    meaningfulUserTurns: ctx.meaningfulUserTurns,
    requiredUserTurns,
    windowKey: sched.windowKey,
  };
}
