import { useCallback, useEffect, useMemo, useState } from "react";
import {
  SPECIAL_THREAD_ICON_IDS,
  type AutomatedThreadDefinitionDto,
  type AutomatedThreadEvaluationDto,
  type AutomatedThreadItemViewDto,
  type AutomatedThreadsProjectViewDto,
  type ProviderModelsDto,
  type SpecialThreadIconId,
} from "../contract";
import { SPECIAL_THREAD_COLORS, SPECIAL_THREAD_ICON_LABELS, SpecialThreadBadgeIcon } from "./special-thread-icon";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

type ProjectOption = {
  projectId: string;
  name: string;
};

function formatDateTime(ms: number | null, timezone?: string): string {
  if (!ms) return "—";
  try {
    return new Intl.DateTimeFormat(undefined, {
      ...(timezone ? { timeZone: timezone } : {}),
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

function statusMeta(evaluation: AutomatedThreadEvaluationDto): {
  label: string;
  dotClass: string;
  badgeClass: string;
} {
  switch (evaluation.state) {
    case "ready":
      return {
        label: "Ready",
        dotClass: "bg-emerald-500",
        badgeClass: "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
      };
    case "scheduled":
      return {
        label: "Scheduled",
        dotClass: "bg-sky-500",
        badgeClass: "border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300",
      };
    case "running":
      return {
        label: "Running",
        dotClass: "bg-amber-500 animate-pulse",
        badgeClass: "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
      };
    case "error_backoff":
      return {
        label: "Backoff",
        dotClass: "bg-destructive",
        badgeClass: "border-destructive/40 bg-destructive/15 text-destructive",
      };
    case "skipped":
      return {
        label: "Skipped",
        dotClass: "bg-amber-500/70",
        badgeClass: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      };
    default:
      return {
        label: "Off",
        dotClass: "bg-muted-foreground/40",
        badgeClass: "border-border bg-muted/60 text-muted-foreground",
      };
  }
}

function createBlankCustomDefinition(): AutomatedThreadDefinitionDto {
  const suffix = Math.random().toString(36).slice(2, 8);
  return {
    id: `custom_${suffix}`,
    isCustom: true,
    name: "Custom Automated Thread",
    role: "Custom",
    icon: "wrench",
    color: "#06b6d4",
    enabled: false,
    autoCreate: false,
    heartbeat: false,
    hidden: false,
    providerId: "",
    model: "",
    schedule: {
      mode: "nightly",
      localTime: "02:00",
      intervalMinutes: 1440,
      cron: "0 2 * * *",
    },
    activity: {
      minMeaningfulUserTurns: 3,
      excludeAutomation: true,
    },
    soul: "You are a dedicated automated thread for this project. Focus on your assigned check-in and report concise, actionable findings.",
    export: "",
    heartbeatPrompt: "Review recent project conversations and report anything that needs attention. If nothing warrants action, reply 'Nothing to report.'",
  };
}

export function AutomatedThreadsDialog({
  projects,
  initialProjectId,
  loadProjectView,
  loadProviders,
  onSaveDefinition,
  onDeleteDefinition,
  onRunNow,
  onOpenThread,
  onClose,
}: {
  projects: ProjectOption[];
  initialProjectId: string;
  loadProjectView: (projectId: string) => Promise<AutomatedThreadsProjectViewDto>;
  loadProviders: () => Promise<ProviderModelsDto[]>;
  onSaveDefinition: (projectId: string, definition: AutomatedThreadDefinitionDto) => Promise<AutomatedThreadItemViewDto>;
  onDeleteDefinition: (projectId: string, definitionId: string) => Promise<void>;
  onRunNow: (
    projectId: string,
    definitionId: string,
    action: "auto_create" | "heartbeat",
  ) => Promise<{ status: "completed" | "skipped" | "error"; threadId: string | null; summary: string }>;
  onOpenThread?: (threadId: string) => void;
  onClose: () => void;
}) {
  const [projectId, setProjectId] = useState(initialProjectId || projects[0]?.projectId || "");
  const [view, setView] = useState<AutomatedThreadsProjectViewDto | null>(null);
  const [providers, setProviders] = useState<ProviderModelsDto[]>([]);
  const [selectedId, setSelectedId] = useState<string>("dream");
  const [draft, setDraft] = useState<AutomatedThreadDefinitionDto | null>(null);
  const [isNewCustom, setIsNewCustom] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "error" | "info"; text: string } | null>(null);

  const refreshView = useCallback(
    async (targetProjectId: string, keepSelectedId?: string) => {
      if (!targetProjectId) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setFeedback(null);
      try {
        const nextView = await loadProjectView(targetProjectId);
        setView(nextView);
        const targetId = keepSelectedId ?? selectedId;
        const found = nextView.items.find((i) => i.definition.id === targetId) ?? nextView.items[0];
        if (found) {
          setSelectedId(found.definition.id);
          setDraft(structuredClone(found.definition));
          setIsNewCustom(false);
        }
      } catch (cause) {
        setFeedback({ tone: "error", text: cause instanceof Error ? cause.message : String(cause) });
      } finally {
        setLoading(false);
      }
    },
    [loadProjectView, selectedId],
  );

  useEffect(() => {
    void loadProviders()
      .then((list) => setProviders(list))
      .catch(() => {});
  }, [loadProviders]);

  useEffect(() => {
    if (projectId) {
      void refreshView(projectId);
    }
  }, [projectId]);

  const selectedItem = useMemo(
    () => view?.items.find((i) => i.definition.id === selectedId) ?? null,
    [view, selectedId],
  );

  const builtInItems = useMemo(
    () => (view?.items ?? []).filter((i) => !i.definition.isCustom),
    [view],
  );
  const customItems = useMemo(
    () => (view?.items ?? []).filter((i) => i.definition.isCustom),
    [view],
  );

  const selectExisting = (item: AutomatedThreadItemViewDto) => {
    setSelectedId(item.definition.id);
    setDraft(structuredClone(item.definition));
    setIsNewCustom(false);
    setFeedback(null);
  };

  const startNewCustom = () => {
    const fresh = createBlankCustomDefinition();
    setSelectedId(fresh.id);
    setDraft(fresh);
    setIsNewCustom(true);
    setFeedback(null);
  };

  const activeProvider = providers.find((p) => p.id === (draft?.providerId ?? ""));
  const availableModels = activeProvider?.models ?? [];

  const handleSave = async () => {
    if (!draft || !projectId) return;
    if (!draft.name.trim()) {
      setFeedback({ tone: "error", text: "Definition name is required." });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const cleaned: AutomatedThreadDefinitionDto = {
        ...draft,
        name: draft.name.trim(),
        role: draft.role.trim() || draft.name.trim(),
        export: draft.builtInId === "dream" ? undefined : (draft.export?.trim() || undefined),
      };
      const updated = await onSaveDefinition(projectId, cleaned);
      setIsNewCustom(false);
      await refreshView(projectId, updated.definition.id);
      setFeedback({ tone: "info", text: `Saved ${updated.definition.name} settings.` });
    } catch (cause) {
      setFeedback({ tone: "error", text: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!draft || !draft.isCustom || isNewCustom || !projectId) return;
    setSaving(true);
    setFeedback(null);
    try {
      await onDeleteDefinition(projectId, draft.id);
      await refreshView(projectId, "dream");
      setFeedback({ tone: "info", text: `Deleted custom definition "${draft.name}".` });
    } catch (cause) {
      setFeedback({ tone: "error", text: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setSaving(false);
    }
  };

  const handleRun = async (action: "auto_create" | "heartbeat") => {
    if (!draft || isNewCustom || !projectId) return;
    setRunningAction(action);
    setFeedback(null);
    try {
      const res = await onRunNow(projectId, draft.id, action);
      await refreshView(projectId, draft.id);
      setFeedback({
        tone: res.status === "error" ? "error" : "info",
        text: res.summary,
      });
    } catch (cause) {
      setFeedback({ tone: "error", text: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setRunningAction(null);
    }
  };

  const isDream = draft?.builtInId === "dream";
  const evalMeta = selectedItem && !isNewCustom ? statusMeta(selectedItem.evaluation) : null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving && !runningAction) onClose(); }}>
      <DialogContent
        className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <DialogHeader className="border-b border-border/70 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pr-6">
            <div>
              <DialogTitle className="text-base">Automated Threads</DialogTitle>
              <DialogDescription className="text-xs">
                Per-project built-in and custom automated threads. All automation and auto-creation default OFF.
              </DialogDescription>
            </div>
            {projects.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium text-muted-foreground">Project</span>
                <select
                  aria-label="Select project"
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="h-8 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                >
                  {projects.map((p) => (
                    <option key={p.projectId} value={p.projectId}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </DialogHeader>

        {loading && !view ? (
          <div className="flex h-64 items-center justify-center text-xs text-muted-foreground">
            Loading automated thread settings…
          </div>
        ) : !projectId ? (
          <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
            No standard projects found.
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-[220px_1fr]">
            {/* Left rail: Built-in & custom definitions */}
            <aside className="flex min-h-0 flex-col border-b border-border/70 bg-muted/20 md:border-r md:border-b-0">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
                <div>
                  <div className="mb-1.5 px-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Built-ins
                  </div>
                  <div className="space-y-0.5">
                    {builtInItems.map((item) => {
                      const active = !isNewCustom && selectedId === item.definition.id;
                      const meta = statusMeta(item.evaluation);
                      return (
                        <button
                          key={item.definition.id}
                          type="button"
                          onClick={() => selectExisting(item)}
                          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                            active
                              ? "bg-accent font-medium text-accent-foreground"
                              : "text-foreground/85 hover:bg-accent/50"
                          }`}
                        >
                          {item.definition.builtInId === "dream" ? (
                            <span className="flex size-4 shrink-0 items-center justify-center text-[13px]" aria-hidden="true">
                              🌙
                            </span>
                          ) : (
                            <SpecialThreadBadgeIcon icon={item.definition.icon} color={item.definition.color} size="sm" />
                          )}
                          <span className="min-w-0 flex-1 truncate">{item.definition.name}</span>
                          <span className={`size-1.5 shrink-0 rounded-full ${meta.dotClass}`} title={meta.label} />
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between px-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Custom
                    </span>
                    <button
                      type="button"
                      onClick={startNewCustom}
                      className="rounded px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/10"
                    >
                      + New
                    </button>
                  </div>
                  {customItems.length === 0 && !isNewCustom ? (
                    <div className="px-2 py-1 text-[11px] text-muted-foreground">
                      No custom definitions yet.
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {customItems.map((item) => {
                        const active = !isNewCustom && selectedId === item.definition.id;
                        const meta = statusMeta(item.evaluation);
                        return (
                          <button
                            key={item.definition.id}
                            type="button"
                            onClick={() => selectExisting(item)}
                            className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                              active
                                ? "bg-accent font-medium text-accent-foreground"
                                : "text-foreground/85 hover:bg-accent/50"
                            }`}
                          >
                            <SpecialThreadBadgeIcon icon={item.definition.icon} color={item.definition.color} size="sm" />
                            <span className="min-w-0 flex-1 truncate">{item.definition.name}</span>
                            <span className={`size-1.5 shrink-0 rounded-full ${meta.dotClass}`} title={meta.label} />
                          </button>
                        );
                      })}
                      {isNewCustom && draft && (
                        <div className="flex items-center gap-2 rounded-md bg-accent px-2 py-1.5 text-xs font-medium text-accent-foreground">
                          <SpecialThreadBadgeIcon icon={draft.icon} color={draft.color} size="sm" />
                          <span className="min-w-0 flex-1 truncate">{draft.name || "New custom"}</span>
                          <span className="text-[10px] text-muted-foreground">new</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </aside>

            {/* Right detail editor */}
            <div className="min-h-0 overflow-y-auto px-5 py-4">
              {draft && (
                <div className="space-y-4">
                  {/* Live Next Run / Skip Reason banner */}
                  {selectedItem && !isNewCustom && evalMeta && (
                    <div
                      data-automated-status={selectedItem.evaluation.state}
                      className="rounded-lg border border-border/70 bg-muted/25 p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${evalMeta.badgeClass}`}>
                          <span className={`size-1.5 rounded-full ${evalMeta.dotClass}`} />
                          {evalMeta.label}
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          Next run:{" "}
                          <strong className="font-medium text-foreground">
                            {formatDateTime(selectedItem.evaluation.nextRunAt, draft.schedule.timezone || view?.timezone)}
                          </strong>
                        </span>
                        {draft.heartbeat && (
                          <span className="ml-auto font-mono text-[10.5px] text-muted-foreground">
                            {selectedItem.evaluation.meaningfulUserTurns}/{selectedItem.evaluation.requiredUserTurns} user turns
                          </span>
                        )}
                      </div>
                      {selectedItem.evaluation.skipReason && (
                        <div className="mt-1.5 text-[11.5px] text-muted-foreground">
                          <span className="font-medium text-foreground/80">Reason:</span>{" "}
                          {selectedItem.evaluation.skipReason}
                        </div>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                        <span>
                          Last success: {formatDateTime(selectedItem.runtime.lastSuccessAt, draft.schedule.timezone || view?.timezone)}
                        </span>
                        {selectedItem.runtime.lastSummary && (
                          <span className="truncate">{selectedItem.runtime.lastSummary}</span>
                        )}
                        {selectedItem.runtime.threadId && onOpenThread && (
                          <button
                            type="button"
                            onClick={() => {
                              onOpenThread(selectedItem.runtime.threadId!);
                              onClose();
                            }}
                            className="ml-auto text-[11px] font-medium text-primary hover:underline"
                          >
                            Open thread →
                          </button>
                        )}
                      </div>
                      {selectedItem.runtime.lastError && (
                        <div className="mt-1.5 rounded border border-destructive/30 bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                          Last error: {selectedItem.runtime.lastError}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Identity (editable for custom, read-only badge for built-ins) */}
                  {draft.isCustom ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">Name</label>
                        <input
                          type="text"
                          value={draft.name}
                          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                          placeholder="e.g. Nightly Security Audit"
                          className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">Role</label>
                        <input
                          type="text"
                          value={draft.role}
                          onChange={(e) => setDraft({ ...draft, role: e.target.value })}
                          placeholder="e.g. Security Auditor"
                          className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">Icon</label>
                        <select
                          value={draft.icon}
                          onChange={(e) => setDraft({ ...draft, icon: e.target.value as SpecialThreadIconId })}
                          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        >
                          {SPECIAL_THREAD_ICON_IDS.map((ic) => (
                            <option key={ic} value={ic}>
                              {SPECIAL_THREAD_ICON_LABELS[ic]}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">Color</label>
                        <div className="flex items-center gap-1.5 pt-1">
                          {SPECIAL_THREAD_COLORS.map((c) => (
                            <button
                              key={c}
                              type="button"
                              onClick={() => setDraft({ ...draft, color: c })}
                              className={`size-5 rounded-full border-2 ${draft.color === c ? "border-foreground scale-110" : "border-transparent"}`}
                              style={{ backgroundColor: c }}
                              aria-label={`Color ${c}`}
                            />
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2.5">
                      {isDream ? (
                        <span className="text-lg" aria-hidden="true">🌙</span>
                      ) : (
                        <SpecialThreadBadgeIcon icon={draft.icon} color={draft.color} size="md" />
                      )}
                      <div>
                        <div className="text-sm font-semibold text-foreground">{draft.name}</div>
                        <div className="text-[11px] text-muted-foreground">
                          Built-in automated thread definition for {view?.projectName}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Independent toggles: Enablement, Auto-create, Heartbeat, Hidden */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border/70 bg-background/50 p-2.5">
                      <input
                        type="checkbox"
                        checked={draft.enabled}
                        onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                        className="mt-0.5 size-3.5 rounded border-input accent-primary"
                      />
                      <span className="min-w-0">
                        <span className="block text-xs font-medium text-foreground">Enabled</span>
                        <span className="block text-[11px] text-muted-foreground">
                          Master switch for this automated thread.
                        </span>
                      </span>
                    </label>

                    <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border/70 bg-background/50 p-2.5">
                      <input
                        type="checkbox"
                        checked={draft.hidden}
                        onChange={(e) => setDraft({ ...draft, hidden: e.target.checked })}
                        className="mt-0.5 size-3.5 rounded border-input accent-primary"
                      />
                      <span className="min-w-0">
                        <span className="block text-xs font-medium text-foreground">Hidden thread</span>
                        <span className="block text-[11px] text-muted-foreground">
                          Keep spawned thread hidden from sidebar.
                        </span>
                      </span>
                    </label>

                    <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border/70 bg-background/50 p-2.5">
                      <input
                        type="checkbox"
                        checked={draft.autoCreate}
                        onChange={(e) => setDraft({ ...draft, autoCreate: e.target.checked })}
                        className="mt-0.5 size-3.5 rounded border-input accent-primary"
                      />
                      <span className="min-w-0">
                        <span className="block text-xs font-medium text-foreground">Auto-create thread</span>
                        <span className="block text-[11px] text-muted-foreground">
                          Automatically spawn thread when missing.
                        </span>
                      </span>
                    </label>

                    <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border/70 bg-background/50 p-2.5">
                      <input
                        type="checkbox"
                        checked={draft.heartbeat}
                        onChange={(e) => setDraft({ ...draft, heartbeat: e.target.checked })}
                        className="mt-0.5 size-3.5 rounded border-input accent-primary"
                      />
                      <span className="min-w-0">
                        <span className="block text-xs font-medium text-foreground">Scheduled heartbeat</span>
                        <span className="block text-[11px] text-muted-foreground">
                          Run scheduled {isDream ? "Dream consolidation" : "check-in"} turns.
                        </span>
                      </span>
                    </label>
                  </div>

                  {/* Model defaults */}
                  <div className="space-y-2 rounded-md border border-border/70 bg-background/40 p-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Model Defaults
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">Agent / Provider</label>
                        <select
                          aria-label="Agent / Provider"
                          value={draft.providerId}
                          onChange={(e) => {
                            const nextProv = e.target.value;
                            const found = providers.find((p) => p.id === nextProv);
                            const defModel = found?.models.find((m) => m.isDefault) ?? found?.models[0];
                            setDraft({
                              ...draft,
                              providerId: nextProv,
                              model: nextProv ? (defModel?.id ?? "") : "",
                            });
                          }}
                          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        >
                          <option value="">
                            {view?.defaults.providerId
                              ? `Inherit default (${view.defaults.providerId})`
                              : "Select provider…"}
                          </option>
                          {providers.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">Model</label>
                        <select
                          aria-label="Model"
                          value={draft.model}
                          disabled={!draft.providerId && availableModels.length === 0}
                          onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-60"
                        >
                          <option value="">
                            {view?.defaults.model
                              ? `Inherit default (${view.defaults.model})`
                              : "Select model…"}
                          </option>
                          {availableModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.displayName}
                              {m.isDefault ? " (default)" : ""}
                            </option>
                          ))}
                          {draft.model && !availableModels.some((m) => m.id === draft.model) && (
                            <option value={draft.model}>{draft.model}</option>
                          )}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Schedule & Activity Conditions */}
                  <div className="space-y-3 rounded-md border border-border/70 bg-background/40 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Schedule & Activity Conditions
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        TZ: {draft.schedule.timezone || view?.timezone || "Local"}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">Schedule mode</label>
                        <select
                          aria-label="Schedule mode"
                          value={draft.schedule.mode}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              schedule: {
                                ...draft.schedule,
                                mode: e.target.value as AutomatedThreadDefinitionDto["schedule"]["mode"],
                              },
                            })
                          }
                          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        >
                          <option value="nightly">Nightly (local time)</option>
                          <option value="interval">Interval (minutes)</option>
                          <option value="cron">Cron expression</option>
                        </select>
                      </div>

                      {draft.schedule.mode === "nightly" ? (
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-foreground">Local time</label>
                          <input
                            type="time"
                            aria-label="Local time"
                            value={draft.schedule.localTime}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                schedule: { ...draft.schedule, localTime: e.target.value || "02:00" },
                              })
                            }
                            className="h-8 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                          />
                        </div>
                      ) : draft.schedule.mode === "interval" ? (
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-foreground">Every (minutes)</label>
                          <input
                            type="number"
                            min={5}
                            max={10080}
                            aria-label="Interval minutes"
                            value={draft.schedule.intervalMinutes}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                schedule: {
                                  ...draft.schedule,
                                  intervalMinutes: Math.max(5, Math.min(10080, Number(e.target.value) || 60)),
                                },
                              })
                            }
                            className="h-8 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                          />
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-foreground">Cron (5-field local)</label>
                          <input
                            type="text"
                            aria-label="Cron expression"
                            value={draft.schedule.cron}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                schedule: { ...draft.schedule, cron: e.target.value },
                              })
                            }
                            placeholder="0 2 * * *"
                            className="h-8 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                          />
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 items-center gap-2.5 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">
                          Min meaningful user turns since last success
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={500}
                          aria-label="Minimum meaningful user turns"
                          value={draft.activity.minMeaningfulUserTurns}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              activity: {
                                ...draft.activity,
                                minMeaningfulUserTurns: Math.max(0, Math.min(500, Number(e.target.value) || 0)),
                              },
                            })
                          }
                          className="h-8 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      </div>

                      <label className="flex cursor-pointer items-center gap-2 pt-4 text-xs">
                        <input
                          type="checkbox"
                          checked={draft.activity.excludeAutomation}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              activity: { ...draft.activity, excludeAutomation: e.target.checked },
                            })
                          }
                          className="size-3.5 rounded border-input accent-primary"
                        />
                        <span>Exclude automation & bot-to-bot turns</span>
                      </label>
                    </div>
                  </div>

                  {/* Prompts / Contract (non-Dream) */}
                  {!isDream && (
                    <div className="space-y-2.5 rounded-md border border-border/70 bg-background/40 p-3">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Instructions & Heartbeat Prompt
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">System instructions (SOUL)</label>
                        <textarea
                          rows={2}
                          value={draft.soul}
                          onChange={(e) => setDraft({ ...draft, soul: e.target.value })}
                          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">
                          Standing contract exported to sibling threads (optional)
                        </label>
                        <textarea
                          rows={2}
                          value={draft.export ?? ""}
                          onChange={(e) => setDraft({ ...draft, export: e.target.value })}
                          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-foreground">Heartbeat prompt</label>
                        <textarea
                          rows={2}
                          value={draft.heartbeatPrompt}
                          onChange={(e) => setDraft({ ...draft, heartbeatPrompt: e.target.value })}
                          className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      </div>
                    </div>
                  )}

                  {feedback && (
                    <p
                      role={feedback.tone === "error" ? "alert" : "status"}
                      className={`text-xs ${feedback.tone === "error" ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}`}
                    >
                      {feedback.text}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        <DialogFooter className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-5 py-3">
          <div className="flex items-center gap-2">
            {draft?.isCustom && !isNewCustom && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={saving || Boolean(runningAction)}
                onClick={() => void handleDelete()}
              >
                Delete
              </Button>
            )}
            {draft && !isNewCustom && selectedItem && !selectedItem.runtime.threadId && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving || Boolean(runningAction)}
                onClick={() => void handleRun("auto_create")}
              >
                {runningAction === "auto_create" ? "Creating…" : "Create thread now"}
              </Button>
            )}
            {draft && !isNewCustom && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving || Boolean(runningAction)}
                onClick={() => void handleRun("heartbeat")}
              >
                {runningAction === "heartbeat"
                  ? "Running…"
                  : isDream
                    ? "Run Dream now"
                    : "Run heartbeat now"}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving || Boolean(runningAction)}
              onClick={onClose}
            >
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!draft || saving || Boolean(runningAction)}
              onClick={() => void handleSave()}
            >
              {saving ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
