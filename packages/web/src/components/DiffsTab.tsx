import { useEffect, useState } from "react";
import { ArrowLeft, ChevronRight, FileCode2, FileMinus2, FilePlus2, RotateCcw } from "lucide-react";
import type { DiffRecord } from "@gemini-mcp/shared";
import { formatRelativeTime } from "../api.js";
import { useI18n } from "../i18n.js";

interface DiffsTabProps {
  diffs: DiffRecord[];
  clientOnline: boolean;
  onRevertDiff: (diffId: string) => Promise<void>;
}

function renderDiffLines(diffText: string) {
  const lines = diffText.split("\n");
  return lines.map((line, index) => {
    let rowClass = "text-[var(--text-secondary)]";
    if (line.startsWith("+") && !line.startsWith("+++")) {
      rowClass = "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300";
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      rowClass = "bg-red-500/12 text-red-700 dark:text-red-300";
    } else if (line.startsWith("@@")) {
      rowClass = "bg-sky-500/10 text-sky-700 dark:text-sky-300";
    } else if (
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("Index:") ||
      line.startsWith("===")
    ) {
      rowClass = "text-[var(--text-faint)]";
    }

    return (
      <div
        key={index}
        className={`flex px-2.5 sm:px-3 py-0.5 font-mono text-[11px] sm:text-[12px] leading-5 min-w-max ${rowClass}`}
      >
        <span className="w-8 sm:w-10 shrink-0 select-none text-[var(--text-faint)] text-right pr-2 sm:pr-3">
          {index + 1}
        </span>
        <span className="whitespace-pre">{line || " "}</span>
      </div>
    );
  });
}

export function DiffsTab({ diffs, clientOnline, onRevertDiff }: DiffsTabProps) {
  const { lang, t } = useI18n();
  const [selectedId, setSelectedId] = useState<string | null>(diffs[0]?.id ?? null);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">("list");
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [revertError, setRevertError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedId && diffs[0]) {
      setSelectedId(diffs[0].id);
    }
  }, [diffs, selectedId]);

  const active = diffs.find((d) => d.id === selectedId) ?? diffs[0] ?? null;

  async function triggerRevert(diff: DiffRecord) {
    const confirmMsg = diff.operation === "create" ? t.revertConfirmCreate : t.revertConfirmWrite;
    if (!window.confirm(confirmMsg)) {
      return;
    }
    setRevertError(null);
    setRevertingId(diff.id);
    try {
      await onRevertDiff(diff.id);
    } catch (err) {
      setRevertError(
        `${t.revertErrorPrefix}${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setRevertingId(null);
    }
  }

  if (diffs.length === 0) {
    return (
      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] py-20 px-4 text-center">
        <FileCode2 className="w-8 h-8 text-[var(--text-faint)] mx-auto mb-3" />
        <h3 className="text-[14px] font-medium text-[var(--text-heading)]">{t.noDiffsTitle}</h3>
        <p className="text-[12px] text-[var(--text-muted)] mt-1">{t.noDiffsDesc}</p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[540px]">
      {/* Left list */}
      <div
        className={`${
          mobilePane === "detail" ? "hidden lg:flex" : "flex"
        } lg:col-span-4 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden flex-col`}
      >
        <div className="px-4 py-3 border-b border-[var(--border-default)] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[12px] font-medium text-[var(--text-heading)]">
              {t.fileChanges} ({diffs.length})
            </div>
            <div className="text-[10px] text-[var(--text-faint)] truncate">
              {t.snapshotLimitHint}
            </div>
          </div>
          <span className="lg:hidden text-[11px] text-[var(--text-muted)] shrink-0">{t.tapToInspect}</span>
        </div>
        <div className="divide-y divide-[var(--border-subtle)] overflow-y-auto max-h-[68vh] lg:max-h-[640px]">
          {diffs.map((diff) => {
            const isSelected = active?.id === diff.id;
            const Icon =
              diff.operation === "create"
                ? FilePlus2
                : diff.operation === "delete"
                  ? FileMinus2
                  : FileCode2;
            return (
              <button
                key={diff.id}
                onClick={() => {
                  setSelectedId(diff.id);
                  setMobilePane("detail");
                  setRevertError(null);
                }}
                className={`w-full text-left px-4 py-3.5 sm:py-3 transition-colors cursor-pointer ${
                  isSelected ? "bg-[var(--bg-hover)]" : "hover:bg-[var(--bg-subtle-hover)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    <span className="text-[13px] sm:text-[12px] font-mono text-[var(--text-heading)] truncate">
                      {diff.filePath.split("/").pop()}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] font-mono shrink-0">
                    <span className="text-emerald-600 dark:text-emerald-400">+{diff.additions}</span>
                    <span className="text-red-600 dark:text-red-400">-{diff.deletions}</span>
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--text-faint)] lg:hidden" />
                  </div>
                </div>
                <div className="mt-1 text-[11px] font-mono text-[var(--text-faint)] truncate">
                  {diff.filePath}
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <div className="flex items-center gap-1.5">
                    <span className="uppercase tracking-wide text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-default)]">
                      {diff.operation}
                    </span>
                    {diff.revertedAt ? (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/25 text-amber-600 dark:text-amber-400">
                        {t.revertedBadge}
                      </span>
                    ) : null}
                  </div>
                  <span>{formatRelativeTime(diff.createdAt, lang)}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Diff Viewer */}
      <div
        className={`${
          mobilePane === "list" ? "hidden lg:flex" : "flex"
        } lg:col-span-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden flex-col`}
      >
        {active && (
          <>
            <div className="lg:hidden px-3 py-2.5 border-b border-[var(--border-default)] bg-[var(--bg-elevated)]">
              <button
                type="button"
                onClick={() => setMobilePane("list")}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-heading)] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                {t.backToFileChanges} ({diffs.length})
              </button>
            </div>
            <div className="px-4 py-3 border-b border-[var(--border-default)] flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-elevated)]">
              <div className="min-w-0 flex-1">
                <div className="text-[12px] sm:text-[13px] font-mono text-[var(--text-heading)] break-all sm:truncate">
                  {active.filePath}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                  {active.workspaceName ? `${active.workspaceName} · ` : ""}
                  {active.summary} · {formatRelativeTime(active.createdAt, lang)}
                </div>
              </div>
              <div className="flex items-center gap-2 text-[12px] font-mono shrink-0">
                <span className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-700 dark:text-emerald-400">
                  +{active.additions}
                </span>
                <span className="px-2 py-0.5 rounded bg-red-500/10 border border-red-500/25 text-red-700 dark:text-red-400">
                  -{active.deletions}
                </span>
                {active.revertedAt ? (
                  <span className="font-sans text-[11px] px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/25 text-amber-600 dark:text-amber-400">
                    {t.revertedBadge}
                  </span>
                ) : active.canRevert ? (
                  <button
                    type="button"
                    disabled={!clientOnline || revertingId === active.id}
                    onClick={() => triggerRevert(active)}
                    className="font-sans h-7 px-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[11px] font-medium text-[var(--text-heading)] hover:border-[var(--border-hover)] hover:bg-[var(--bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" />
                    {revertingId === active.id ? t.reverting : t.revertChange}
                  </button>
                ) : (
                  <span className="font-sans text-[11px] px-2 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[var(--text-faint)]">
                    {t.snapshotExpired}
                  </span>
                )}
              </div>
            </div>
            {revertError && (
              <div className="px-4 py-2 text-[12px] bg-red-500/10 border-b border-red-500/25 text-red-600 dark:text-red-400">
                {revertError}
              </div>
            )}
            <div className="flex-1 overflow-auto bg-[var(--bg-code)] py-2 max-h-[65vh] lg:max-h-[600px]">
              {renderDiffLines(active.diffText)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
