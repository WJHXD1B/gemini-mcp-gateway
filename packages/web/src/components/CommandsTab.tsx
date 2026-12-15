import { useState } from "react";
import { Check, ChevronDown, ChevronRight, Terminal, X } from "lucide-react";
import type { CommandRecord, CommandStatus, RiskLevel } from "@gemini-mcp/shared";
import { formatRelativeTime } from "../api.js";
import { useI18n } from "../i18n.js";

interface CommandsTabProps {
  commands: CommandRecord[];
  onResolveCommand: (id: string, decision: "allow" | "reject") => Promise<void>;
}

const RISK_STYLES: Record<RiskLevel, string> = {
  safe: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  moderate: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  high: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400"
};

const STATUS_STYLES: Record<CommandStatus, string> = {
  pending_approval: "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
  auto_approved: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  user_approved: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  bypassed: "border-purple-500/30 bg-purple-500/10 text-purple-700 dark:text-purple-300",
  rejected: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400",
  completed: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  failed: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400"
};

export function CommandsTab({ commands, onResolveCommand }: CommandsTabProps) {
  const { lang, t } = useI18n();
  const [filter, setFilter] = useState<"all" | "pending" | "failed">("all");
  const [expandedId, setExpandedId] = useState<string | null>(commands[0]?.id ?? null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const filtered = commands.filter((cmd) => {
    if (filter === "pending") return cmd.status === "pending_approval";
    if (filter === "failed") return cmd.status === "failed" || cmd.status === "rejected";
    return true;
  });

  async function handleAction(id: string, decision: "allow" | "reject") {
    setBusyId(id);
    try {
      await onResolveCommand(id, decision);
    } finally {
      setBusyId(null);
    }
  }

  const filterLabels: Record<"all" | "pending" | "failed", string> = {
    all: t.filterAll,
    pending: t.filterPending,
    failed: t.filterFailed
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-default)]">
          {(["all", "pending", "failed"] as const).map((key) => (
            <button
              key={key}
              onClick={() => setFilter(key)}
              className={`px-3 py-1.5 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                filter === key
                  ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-heading)]"
              }`}
            >
              {filterLabels[key]}
            </button>
          ))}
        </div>
        <div className="text-[12px] text-[var(--text-muted)]">
          {t.showingPrefix}
          {filtered.length}
          {t.showingMiddle}
          {commands.length}
          {t.showingSuffix}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] py-20 text-center px-4">
          <Terminal className="w-8 h-8 text-[var(--text-faint)] mx-auto mb-3" />
          <h3 className="text-[14px] font-medium text-[var(--text-heading)]">
            {t.noCommandsTitle}
          </h3>
          <p className="text-[12px] text-[var(--text-muted)] mt-1">{t.noCommandsDesc}</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((cmd) => {
            const isExpanded = expandedId === cmd.id;
            const isPending = cmd.status === "pending_approval";
            const statusText = t[`status_${cmd.status}` as keyof typeof t] as string;
            const riskText = t[`risk_${cmd.effectiveRisk}` as keyof typeof t] as string;
            return (
              <div
                key={cmd.id}
                className={`rounded-lg border bg-[var(--bg-surface)] overflow-hidden ${
                  isPending ? "border-amber-500/50" : "border-[var(--border-default)]"
                }`}
              >
                <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
                  <button
                    onClick={() => setExpandedId(isExpanded ? null : cmd.id)}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-[13px] font-mono text-[var(--text-heading)] break-all sm:truncate">
                        $ {cmd.command}
                      </div>
                      <div className="text-[11px] font-mono text-[var(--text-muted)] truncate mt-0.5">
                        {cmd.cwd}
                        {cmd.durationMs !== null ? ` · ${cmd.durationMs}ms` : ""}
                        {cmd.exitCode !== null ? ` · exit ${cmd.exitCode}` : ""}
                        <span className="sm:hidden">
                          {" "}
                          · {formatRelativeTime(cmd.createdAt, lang)}
                        </span>
                      </div>
                    </div>
                  </button>

                  <div className="flex items-center gap-2 shrink-0 pl-6 sm:pl-0">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${RISK_STYLES[cmd.effectiveRisk]}`}
                    >
                      {t.riskPrefix}
                      {riskText}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${STATUS_STYLES[cmd.status]}`}
                    >
                      {statusText}
                    </span>
                    <span className="text-[11px] text-[var(--text-faint)] hidden sm:inline">
                      {formatRelativeTime(cmd.createdAt, lang)}
                    </span>
                  </div>
                </div>

                {isPending && (
                  <div className="px-4 py-3 sm:py-2.5 bg-amber-500/10 border-t border-amber-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="text-[12px] text-amber-800 dark:text-amber-200">
                      <span className="font-medium">{t.reasonLabel}</span> {cmd.riskReason}
                      <span className="ml-2 text-[11px] font-mono text-[var(--text-muted)]">
                        (id: {cmd.id.slice(0, 8)})
                      </span>
                    </div>
                    <div className="flex items-center gap-2 w-full sm:w-auto">
                      <button
                        disabled={busyId === cmd.id}
                        onClick={() => handleAction(cmd.id, "reject")}
                        className="flex-1 sm:flex-none h-9 sm:h-7 px-3 sm:px-2.5 rounded border border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300 text-[12px] font-medium inline-flex items-center justify-center gap-1 hover:bg-red-500/20 disabled:opacity-40 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        {t.denyBtn}
                      </button>
                      <button
                        disabled={busyId === cmd.id}
                        onClick={() => handleAction(cmd.id, "allow")}
                        className="flex-1 sm:flex-none h-9 sm:h-7 px-3 rounded bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] text-[12px] font-medium inline-flex items-center justify-center gap-1 hover:bg-[var(--btn-primary-hover)] disabled:opacity-40 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        {t.allowBtn}
                      </button>
                    </div>
                  </div>
                )}

                {isExpanded && (
                  <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 space-y-3">
                    <div className="text-[12px] text-[var(--text-muted)]">
                      <span className="text-[var(--text-secondary)] font-medium">
                        {t.policyEvalPrefix}
                      </span>{" "}
                      mode={cmd.mode}, modelRisk={cmd.modelRisk}, effectiveRisk={cmd.effectiveRisk} —{" "}
                      {cmd.riskReason}
                    </div>
                    {cmd.stdout && (
                      <div>
                        <div className="text-[11px] font-mono uppercase text-[var(--text-faint)] mb-1">
                          stdout
                        </div>
                        <pre className="rounded border border-[var(--border-subtle)] bg-[var(--bg-code)] p-3 text-[12px] font-mono text-[var(--text-primary)] overflow-x-auto max-h-72">
                          {cmd.stdout}
                        </pre>
                      </div>
                    )}
                    {cmd.stderr && (
                      <div>
                        <div className="text-[11px] font-mono uppercase text-red-600 dark:text-red-400/80 mb-1">
                          stderr
                        </div>
                        <pre className="rounded border border-red-500/25 bg-red-500/5 p-3 text-[12px] font-mono text-red-700 dark:text-red-300 overflow-x-auto max-h-72">
                          {cmd.stderr}
                        </pre>
                      </div>
                    )}
                    {!cmd.stdout && !cmd.stderr && (
                      <div className="text-[12px] font-mono text-[var(--text-faint)]">
                        {t.noOutput}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
