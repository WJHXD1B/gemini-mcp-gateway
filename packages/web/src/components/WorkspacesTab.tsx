import { useState, type FormEvent } from "react";
import { BookOpen, CheckCircle2, FolderPlus, GitBranch, Plus, RefreshCw, Trash2, X, XCircle } from "lucide-react";
import type { SkillsState, Workspace } from "@gemini-mcp/shared";
import { api } from "../api.js";
import { useI18n } from "../i18n.js";

interface WorkspacesTabProps {
  deviceId: string;
  workspaces: Workspace[];
  skills: SkillsState;
  clientOnline: boolean;
  onSkillsUpdated: (next: SkillsState) => void;
  onRefresh: () => Promise<void>;
}

export function WorkspacesTab({
  deviceId,
  workspaces,
  skills,
  clientOnline,
  onSkillsUpdated,
  onRefresh
}: WorkspacesTabProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [wsPath, setWsPath] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [customSkillPath, setCustomSkillPath] = useState("");
  const [skillsBusy, setSkillsBusy] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await api.addWorkspace(deviceId, { name, path: wsPath, description });
      setName("");
      setWsPath("");
      setDescription("");
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add workspace");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggle(ws: Workspace) {
    await api.updateWorkspace(deviceId, ws.id, { enabled: !ws.enabled });
    await onRefresh();
  }

  async function handleVerify(id: string) {
    setVerifyingId(id);
    try {
      await api.verifyWorkspace(deviceId, id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to verify path");
    } finally {
      setVerifyingId(null);
    }
  }

  async function handleDelete(id: string) {
    await api.deleteWorkspace(deviceId, id);
    await onRefresh();
  }

  async function handleToggleSkillsEnabled() {
    setSkillsError(null);
    setSkillsBusy(true);
    try {
      const next = await api.updateSkills(deviceId, { enabled: !skills.config.enabled });
      onSkillsUpdated(next);
    } catch (err) {
      setSkillsError(err instanceof Error ? err.message : "Failed to update skills");
    } finally {
      setSkillsBusy(false);
    }
  }

  async function handleToggleAutoDiscover() {
    setSkillsError(null);
    setSkillsBusy(true);
    try {
      const next = await api.updateSkills(deviceId, {
        autoDiscover: !skills.config.autoDiscover
      });
      onSkillsUpdated(next);
    } catch (err) {
      setSkillsError(err instanceof Error ? err.message : "Failed to update auto-discover");
    } finally {
      setSkillsBusy(false);
    }
  }

  async function handleAddCustomSkillPath(e: FormEvent) {
    e.preventDefault();
    const trimmed = customSkillPath.trim();
    if (!trimmed) return;
    setSkillsError(null);
    setSkillsBusy(true);
    try {
      const nextPaths = Array.from(new Set([...skills.config.customPaths, trimmed]));
      const next = await api.updateSkills(deviceId, { customPaths: nextPaths });
      onSkillsUpdated(next);
      setCustomSkillPath("");
    } catch (err) {
      setSkillsError(err instanceof Error ? err.message : "Failed to add skill path");
    } finally {
      setSkillsBusy(false);
    }
  }

  async function handleRemoveCustomSkillPath(targetPath: string) {
    setSkillsError(null);
    setSkillsBusy(true);
    try {
      const nextPaths = skills.config.customPaths.filter((p) => p !== targetPath);
      const next = await api.updateSkills(deviceId, { customPaths: nextPaths });
      onSkillsUpdated(next);
    } catch (err) {
      setSkillsError(err instanceof Error ? err.message : "Failed to remove skill path");
    } finally {
      setSkillsBusy(false);
    }
  }

  async function handleRescanSkills() {
    setSkillsError(null);
    setSkillsBusy(true);
    try {
      const next = await api.rescanSkills(deviceId);
      onSkillsUpdated(next);
    } catch (err) {
      setSkillsError(err instanceof Error ? err.message : "Failed to scan skills");
    } finally {
      setSkillsBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Add Workspace Form */}
      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5">
        <div className="flex items-center gap-2 mb-1">
          <FolderPlus className="w-4 h-4 text-[var(--text-heading)]" />
          <h2 className="text-[14px] font-semibold text-[var(--text-heading)]">
            {t.addWorkspaceTitle}
          </h2>
        </div>
        <p className="text-[12px] text-[var(--text-muted)] mb-4">{t.addWorkspaceDesc}</p>

        <form onSubmit={handleAdd} className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-3">
            <label className="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
              {t.wsNameLabel}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.wsNamePlaceholder}
              className="w-full h-9 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] text-[var(--text-heading)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--border-focus)]"
            />
          </div>
          <div className="md:col-span-5">
            <label className="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
              {t.wsPathLabel}
            </label>
            <input
              type="text"
              required
              value={wsPath}
              onChange={(e) => setWsPath(e.target.value)}
              placeholder={t.wsPathPlaceholder}
              className="w-full h-9 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] font-mono text-[var(--text-heading)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--border-focus)]"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-[11px] font-medium text-[var(--text-muted)] mb-1">
              {t.wsNoteLabel}
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t.wsNotePlaceholder}
              className="w-full h-9 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] text-[var(--text-heading)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--border-focus)]"
            />
          </div>
          <div className="md:col-span-2 flex items-end">
            <button
              type="submit"
              disabled={submitting || !wsPath.trim()}
              className="w-full h-9 rounded-md bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] text-[13px] font-medium hover:bg-[var(--btn-primary-hover)] disabled:opacity-40 cursor-pointer"
            >
              {submitting ? t.wsAdding : t.wsAddBtn}
            </button>
          </div>
        </form>

        {error && (
          <div className="mt-3 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-[12px] text-red-700 dark:text-red-400">
            {error}
          </div>
        )}
      </div>

      {/* Workspace List */}
      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--border-default)] flex flex-wrap items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-[var(--text-heading)]">
            {t.registeredWorkspaces} ({workspaces.length})
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">{t.wsBoundaryHint}</span>
        </div>

        {workspaces.length === 0 ? (
          <div className="py-16 text-center text-[13px] text-[var(--text-faint)] px-4">
            {t.wsEmpty}
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {workspaces.map((ws) => (
              <div
                key={ws.id}
                className="px-5 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[var(--bg-subtle-hover)] transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-[14px] font-medium text-[var(--text-heading)]">
                      {ws.name}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                        ws.enabled
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                          : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                      }`}
                    >
                      {ws.enabled ? t.wsEnabled : t.wsDisabled}
                    </span>
                    {ws.existsOnClient === true && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {t.wsVerified}
                      </span>
                    )}
                    {ws.existsOnClient === false && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-red-600 dark:text-red-400">
                        <XCircle className="w-3.5 h-3.5" />
                        {t.wsNotFound}
                      </span>
                    )}
                    {ws.gitBranch && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[11px] font-mono text-[var(--text-secondary)]">
                        <GitBranch className="w-3 h-3" />
                        {ws.gitBranch}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[12px] font-mono text-[var(--text-muted)] truncate">
                    {ws.path}
                  </div>
                  {ws.description && (
                    <div className="mt-0.5 text-[12px] text-[var(--text-faint)]">
                      {ws.description}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 w-full sm:w-auto shrink-0">
                  <button
                    disabled={!clientOnline || verifyingId === ws.id}
                    onClick={() => handleVerify(ws.id)}
                    title={clientOnline ? t.wsVerifyBtn : t.offline}
                    className="h-9 sm:h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:border-[var(--border-hover)] disabled:opacity-40 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${verifyingId === ws.id ? "animate-spin" : ""}`}
                    />
                    {t.wsVerifyBtn}
                  </button>

                  <button
                    onClick={() => handleToggle(ws)}
                    className="h-9 sm:h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:border-[var(--border-hover)] cursor-pointer"
                  >
                    {ws.enabled ? t.wsDisableBtn : t.wsEnableBtn}
                  </button>

                  <button
                    onClick={() => handleDelete(ws.id)}
                    className="h-9 w-9 sm:h-8 sm:w-8 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-red-500 hover:border-red-500/40 inline-flex items-center justify-center cursor-pointer"
                    title={t.wsRemoveTitle}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Agent Skills (Read-Only) */}
      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border-default)] flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-[var(--text-heading)]" />
              <h2 className="text-[14px] font-semibold text-[var(--text-heading)]">
                {t.skillsTitle}
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                {t.skillsReadOnlyBadge}
              </span>
            </div>
            <p className="mt-1 text-[12px] text-[var(--text-muted)]">{t.skillsDesc}</p>
          </div>

          <div className="flex items-center gap-2">
            {skills.config.enabled && (
              <button
                type="button"
                disabled={!clientOnline || skillsBusy}
                onClick={handleRescanSkills}
                title={clientOnline ? t.skillsRescanBtn : t.offline}
                className="h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:border-[var(--border-hover)] disabled:opacity-40 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${skillsBusy ? "animate-spin" : ""}`} />
                {skillsBusy ? t.skillsScanning : t.skillsRescanBtn}
              </button>
            )}
            <button
              type="button"
              disabled={skillsBusy}
              onClick={handleToggleSkillsEnabled}
              className={`h-8 px-3 rounded-md text-[12px] font-medium border transition-colors cursor-pointer disabled:opacity-40 ${
                skills.config.enabled
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                  : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-heading)]"
              }`}
            >
              {skills.config.enabled ? t.wsDisableBtn : t.wsEnableBtn}
            </button>
          </div>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--text-secondary)] select-none">
              <input
                type="checkbox"
                checked={skills.config.autoDiscover}
                disabled={skillsBusy}
                onChange={handleToggleAutoDiscover}
                className="rounded border-[var(--border-default)] accent-[var(--text-heading)]"
              />
              <span>{t.skillsAutoDiscoverLabel}</span>
            </label>
          </div>

          <form onSubmit={handleAddCustomSkillPath} className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={customSkillPath}
              onChange={(e) => setCustomSkillPath(e.target.value)}
              placeholder={t.skillsCustomPathPlaceholder}
              className="flex-1 h-9 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] font-mono text-[var(--text-heading)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--border-focus)]"
            />
            <button
              type="submit"
              disabled={skillsBusy || !customSkillPath.trim()}
              className="h-9 px-3.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] font-medium text-[var(--text-heading)] hover:border-[var(--border-hover)] disabled:opacity-40 inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {t.skillsAddPathBtn}
            </button>
          </form>

          {skills.config.customPaths.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {skills.config.customPaths.map((p) => (
                <span
                  key={p}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[11px] font-mono text-[var(--text-secondary)]"
                >
                  <span>{p}</span>
                  <button
                    type="button"
                    disabled={skillsBusy}
                    onClick={() => handleRemoveCustomSkillPath(p)}
                    title={t.skillsRemovePathTitle}
                    className="text-[var(--text-muted)] hover:text-red-500 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {skillsError && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-[12px] text-red-700 dark:text-red-400">
              {skillsError}
            </div>
          )}

          {!skills.config.enabled ? (
            <div className="rounded-md border border-dashed border-[var(--border-default)] py-6 text-center text-[12px] text-[var(--text-faint)]">
              {t.skillsDisabledEmpty}
            </div>
          ) : skills.index.skills.length === 0 ? (
            <div className="rounded-md border border-dashed border-[var(--border-default)] py-6 text-center text-[12px] text-[var(--text-faint)]">
              {t.skillsNoneFound}
            </div>
          ) : (
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-hidden">
              <div className="px-3.5 py-2 border-b border-[var(--border-subtle)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>
                  {t.skillsDiscoveredCount} ({skills.index.skills.length})
                </span>
                {skills.index.scannedRoots.length > 0 && (
                  <span className="font-mono truncate max-w-[60%]">
                    {skills.index.scannedRoots.join(", ")}
                  </span>
                )}
              </div>
              <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border-subtle)]">
                {skills.index.skills.map((skill) => (
                  <div key={`${skill.source}:${skill.name}`} className="px-3.5 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[12px] font-semibold font-mono text-[var(--text-heading)]">
                        {skill.name}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]">
                        {skill.source}
                      </span>
                    </div>
                    {skill.description && (
                      <p className="mt-0.5 text-[11px] text-[var(--text-muted)] leading-relaxed">
                        {skill.description}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
