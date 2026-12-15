import { useState } from "react";
import {
  Activity,
  AlertCircle,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  Eye,
  EyeOff,
  FileDiff,
  FolderGit2,
  Laptop,
  ListTodo,
  Shield,
  Terminal,
  Trash2,
  Zap
} from "lucide-react";
import type {
  ActivityRecord,
  DeviceSummary,
  ExecutionMode,
  GlobalSettings,
  PublicSettings,
  SystemStatus,
  TodoListState
} from "@gemini-mcp/shared";
import { formatRelativeTime } from "../api.js";
import { useI18n } from "../i18n.js";

interface OverviewTabProps {
  activeDevice: DeviceSummary | null;
  status: SystemStatus;
  settings: PublicSettings | null;
  globalSettings: GlobalSettings | null;
  activities: ActivityRecord[];
  todoList: TodoListState;
  onRevealDeviceToken: () => Promise<void>;
  onRevealClientToken: () => Promise<void>;
  onSwitchMode: (mode: ExecutionMode) => Promise<void>;
  onClearTodoList: () => Promise<void>;
  onNavigate: (tab: "diffs" | "commands" | "workspaces" | "settings") => void;
}

export function OverviewTab({
  activeDevice,
  status,
  settings,
  globalSettings,
  activities,
  todoList,
  onRevealDeviceToken,
  onRevealClientToken,
  onSwitchMode,
  onClearTodoList,
  onNavigate
}: OverviewTabProps) {
  const { lang, t } = useI18n();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [clearingTodo, setClearingTodo] = useState(false);

  const todoTotal = todoList.items.length;
  const todoCompleted = todoList.items.filter((i) => i.status === "completed").length;
  const todoPct = todoTotal > 0 ? Math.round((todoCompleted / todoTotal) * 100) : 0;

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://your-worker.workers.dev";
  const deviceId = activeDevice?.deviceId ?? status.deviceId;
  const mcpUrl = `${origin}/mcp/${deviceId}`;
  const gatewayHeader = settings?.gatewayHeaderName ?? "X-Gateway-Token";
  const gatewayToken =
    settings?.gatewayTokenFull ?? settings?.gatewayTokenPreview ?? "<DEVICE_PASSWORD>";
  const clientToken =
    globalSettings?.clientTokenFull ?? globalSettings?.clientTokenPreview ?? "<CLIENT_TOKEN>";

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        [activeDevice?.name || deviceId]: {
          httpUrl: mcpUrl,
          headers: {
            Authorization: `Bearer ${gatewayToken}`,
            [gatewayHeader]: gatewayToken
          }
        }
      }
    },
    null,
    2
  );

  const connectCmd = `gemini-mcp --url ${origin} --token ${clientToken}`;

  function copyText(key: string, value: string) {
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  async function handleModeChange(mode: ExecutionMode) {
    if (status.executionMode === mode || switching) return;
    setSwitching(true);
    try {
      await onSwitchMode(mode);
    } finally {
      setSwitching(false);
    }
  }

  if (!activeDevice) {
    return (
      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-6 sm:p-8 max-w-2xl mx-auto space-y-4">
        <div className="flex items-center gap-2.5 text-[var(--text-heading)]">
          <Laptop className="w-5 h-5" />
          <h2 className="text-[16px] font-semibold">{t.onboardingTitle}</h2>
        </div>
        <p className="text-[13px] text-[var(--text-muted)] leading-relaxed">
          {t.onboardingDescPrefix}{" "}
          <code className="font-mono text-[var(--text-heading)]">/mcp/&lt;deviceId&gt;</code>{" "}
          {t.onboardingDescSuffix}
        </p>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
            <span>{t.runOnWorkstation}</span>
            <div className="flex items-center gap-3">
              {!globalSettings?.clientTokenFull && (
                <button
                  onClick={onRevealClientToken}
                  className="text-[var(--text-heading)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  {t.revealToken}
                </button>
              )}
              <button
                onClick={() => copyText("onboarding-cmd", connectCmd)}
                className="text-[var(--text-heading)] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedKey === "onboarding-cmd" ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedKey === "onboarding-cmd" ? t.copied : t.copy}
              </button>
            </div>
          </div>
          <pre className="rounded-md border border-[var(--border-default)] bg-[var(--bg-code)] p-3.5 text-[12px] font-mono text-[var(--text-primary)] overflow-x-auto">
            {connectCmd}
          </pre>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Hero Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Local Client Status */}
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[var(--text-muted)] uppercase tracking-wider">
                {t.deviceRelay}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${
                  status.online
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                    : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    status.online ? "bg-emerald-500 animate-pulse" : "bg-red-500"
                  }`}
                />
                {status.online ? t.online : t.offline}
              </span>
            </div>

            <div className="mt-4 space-y-1.5">
              <div className="text-[18px] font-semibold text-[var(--text-heading)] tracking-tight truncate">
                {activeDevice.name}
              </div>
              <div className="text-[12px] font-mono text-[var(--text-secondary)] truncate">
                ID: {deviceId}
              </div>
              <div className="text-[12px] font-mono text-[var(--text-muted)] truncate">
                {activeDevice.hostname} · {activeDevice.platform}/{activeDevice.arch} ·{" "}
                {activeDevice.nodeVersion}
                {activeDevice.clientVersion ? ` · ${activeDevice.clientVersion}` : ""}
              </div>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-[var(--border-subtle)] flex items-center justify-between text-[12px] text-[var(--text-muted)]">
            <span>
              {status.online && status.client
                ? `${t.connectedPrefix}${formatRelativeTime(status.client.connectedAt, lang)}`
                : activeDevice.lastSeenAt
                  ? `${t.lastSeenPrefix}${formatRelativeTime(activeDevice.lastSeenAt, lang)}`
                  : t.hibernationReady}
            </span>
            <button
              onClick={() => onNavigate("settings")}
              className="text-[var(--text-heading)] hover:underline cursor-pointer"
            >
              {t.deviceSettingsLink}
            </button>
          </div>
        </div>

        {/* Execution Policy Card */}
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[var(--text-muted)] uppercase tracking-wider">
                {t.commandPolicy}
              </span>
              {status.pendingApprovalCount > 0 && (
                <button
                  onClick={() => onNavigate("commands")}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 cursor-pointer"
                >
                  {status.pendingApprovalCount}
                  {t.pendingSuffix}
                </button>
              )}
            </div>

            <div className="mt-4 grid grid-cols-2 gap-1.5 sm:gap-2 p-1 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-default)]">
              <button
                type="button"
                disabled={switching}
                onClick={() => handleModeChange("auto")}
                className={`h-10 sm:h-9 px-2 rounded-md text-[12px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  status.executionMode === "auto"
                    ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-heading)]"
                }`}
              >
                <Shield className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.modeAutoShort}</span>
              </button>
              <button
                type="button"
                disabled={switching}
                onClick={() => handleModeChange("bypass")}
                className={`h-10 sm:h-9 px-2 rounded-md text-[12px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  status.executionMode === "bypass"
                    ? "bg-amber-400 text-black"
                    : "text-[var(--text-muted)] hover:text-[var(--text-heading)]"
                }`}
              >
                <Zap className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.modeBypassShort}</span>
              </button>
            </div>
          </div>

          <p className="mt-4 text-[12px] text-[var(--text-muted)] leading-relaxed">
            {status.executionMode === "auto" ? t.modeAutoDesc : t.modeBypassDesc}
          </p>
        </div>

        {/* Metrics Summary */}
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 flex flex-col justify-between">
          <span className="text-[12px] font-medium text-[var(--text-muted)] uppercase tracking-wider">
            {t.deviceTelemetry}
          </span>
          <div className="grid grid-cols-3 gap-2 sm:gap-3 my-4">
            <button
              onClick={() => onNavigate("workspaces")}
              className="text-left rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 sm:p-3 hover:border-[var(--border-hover)] transition-colors cursor-pointer min-w-0"
            >
              <FolderGit2 className="w-4 h-4 text-[var(--text-muted)] mb-1.5 sm:mb-2" />
              <div className="text-[17px] sm:text-[20px] font-semibold text-[var(--text-heading)] truncate">
                {status.enabledWorkspaceCount}
                <span className="text-[11px] sm:text-[12px] text-[var(--text-faint)] font-normal">
                  /{status.workspaceCount}
                </span>
              </div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">
                {t.workspacesLabel}
              </div>
            </button>

            <button
              onClick={() => onNavigate("diffs")}
              className="text-left rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 sm:p-3 hover:border-[var(--border-hover)] transition-colors cursor-pointer min-w-0"
            >
              <FileDiff className="w-4 h-4 text-[var(--text-muted)] mb-1.5 sm:mb-2" />
              <div className="text-[17px] sm:text-[20px] font-semibold text-[var(--text-heading)] truncate">
                {status.diffCount}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">{t.diffsLabel}</div>
            </button>

            <button
              onClick={() => onNavigate("commands")}
              className="text-left rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 sm:p-3 hover:border-[var(--border-hover)] transition-colors cursor-pointer min-w-0"
            >
              <Terminal className="w-4 h-4 text-[var(--text-muted)] mb-1.5 sm:mb-2" />
              <div className="text-[17px] sm:text-[20px] font-semibold text-[var(--text-heading)] truncate">
                {status.commandCount}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">
                {t.commandsLabel}
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* Active Task Todo Progress (only shown during multi-step tasks) */}
      {todoTotal > 0 && (
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <ListTodo className="w-4 h-4 text-sky-500 shrink-0" />
              <h2 className="text-[14px] font-semibold text-[var(--text-heading)] truncate">
                {todoList.title || t.taskProgressTitle}
              </h2>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] shrink-0">
                {todoCompleted}/{todoTotal}
              </span>
            </div>
            <button
              type="button"
              disabled={clearingTodo}
              onClick={async () => {
                setClearingTodo(true);
                try {
                  await onClearTodoList();
                } finally {
                  setClearingTodo(false);
                }
              }}
              className="h-7 px-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[11px] text-[var(--text-muted)] hover:text-red-500 hover:border-red-500/40 disabled:opacity-45 inline-flex items-center gap-1 cursor-pointer transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              {t.clearTodoList}
            </button>
          </div>

          <div className="h-1.5 w-full rounded-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${todoPct}%` }}
            />
          </div>

          <div className="space-y-1.5 max-h-[240px] overflow-y-auto pr-1">
            {todoList.items.map((item, idx) => {
              const isDone = item.status === "completed";
              const isActive = item.status === "in_progress";
              const isBlocked = item.status === "blocked";
              const statusLabel = isDone
                ? t.todoStatusCompleted
                : isActive
                  ? t.todoStatusInProgress
                  : isBlocked
                    ? t.todoStatusBlocked
                    : t.todoStatusPending;
              return (
                <div
                  key={`${item.id}-${idx}`}
                  className={`rounded-md border px-3 py-2 flex items-center justify-between gap-3 ${
                    isActive
                      ? "border-sky-500/35 bg-sky-500/8"
                      : isBlocked
                        ? "border-amber-500/35 bg-amber-500/8"
                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    {isDone ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 mt-0.5 shrink-0" />
                    ) : isActive ? (
                      <span className="w-4 h-4 flex items-center justify-center mt-0.5 shrink-0">
                        <span className="w-2.5 h-2.5 rounded-full bg-sky-500 animate-pulse" />
                      </span>
                    ) : isBlocked ? (
                      <AlertCircle className="w-4 h-4 text-amber-500 mt-0.5 shrink-0" />
                    ) : (
                      <Circle className="w-4 h-4 text-[var(--text-faint)] mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div
                        className={`text-[12px] font-medium ${
                          isDone
                            ? "line-through text-[var(--text-muted)]"
                            : "text-[var(--text-primary)]"
                        }`}
                      >
                        <span className="font-mono text-[11px] text-[var(--text-faint)] mr-1.5">
                          #{item.id}
                        </span>
                        {item.title}
                      </div>
                      {item.note && (
                        <div className="text-[11px] text-[var(--text-muted)] truncate">
                          {item.note}
                        </div>
                      )}
                    </div>
                  </div>
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded-full shrink-0 border ${
                      isDone
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                        : isActive
                          ? "border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400"
                          : isBlocked
                            ? "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                            : "border-[var(--border-default)] text-[var(--text-faint)]"
                    }`}
                  >
                    {statusLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Dedicated Device MCP Endpoint + Live Activity Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--text-heading)]">
                {t.dedicatedEndpointTitle}
              </h2>
              <p className="text-[12px] text-[var(--text-muted)]">
                {t.dedicatedEndpointDescPrefix}
                <span className="text-[var(--text-heading)] font-medium">{activeDevice.name}</span>
                {t.dedicatedEndpointDescSuffix}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={onRevealDeviceToken}
                className="h-8 px-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] inline-flex items-center gap-1.5 cursor-pointer"
                title={settings?.gatewayTokenFull ? t.hide : t.reveal}
              >
                {settings?.gatewayTokenFull ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">
                  {settings?.gatewayTokenFull ? t.hide : t.reveal}
                </span>
              </button>
              <button
                onClick={() => copyText("snippet", mcpSnippet)}
                className="h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:border-[var(--border-hover)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copiedKey === "snippet" ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedKey === "snippet" ? t.copied : t.copyConfig}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2">
            <div className="flex items-center justify-between rounded-md border border-[var(--border-default)] bg-[var(--bg-code)] px-3 py-2 min-w-0">
              <div className="min-w-0">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-faint)]">
                  {t.mcpServerUrlLabel}
                </div>
                <code className="text-[12px] font-mono text-[var(--text-heading)] block truncate">
                  {mcpUrl}
                </code>
              </div>
              <button
                onClick={() => copyText("url", mcpUrl)}
                className="ml-2 text-[var(--text-muted)] hover:text-[var(--text-heading)] cursor-pointer shrink-0"
                title={t.copy}
              >
                {copiedKey === "url" ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="flex items-center justify-between rounded-md border border-[var(--border-default)] bg-[var(--bg-code)] px-3 py-2 min-w-0">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-wider text-[var(--text-faint)]">
                    {t.oauthClientIdLabel}
                  </div>
                  <code className="text-[12px] font-mono text-[var(--text-heading)] block truncate">
                    {deviceId}
                  </code>
                </div>
                <button
                  onClick={() => copyText("dev-id", deviceId)}
                  className="ml-2 text-[var(--text-muted)] hover:text-[var(--text-heading)] cursor-pointer shrink-0"
                  title={t.copy}
                >
                  {copiedKey === "dev-id" ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              <div className="flex items-center justify-between rounded-md border border-[var(--border-default)] bg-[var(--bg-code)] px-3 py-2 min-w-0">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-wider text-[var(--text-faint)]">
                    {t.oauthClientSecretLabel}
                  </div>
                  <code className="text-[12px] font-mono text-[var(--text-heading)] block truncate">
                    {gatewayToken}
                  </code>
                </div>
                <button
                  disabled={!settings?.gatewayTokenFull}
                  onClick={() => copyText("dev-pass", gatewayToken)}
                  className="ml-2 text-[var(--text-muted)] hover:text-[var(--text-heading)] disabled:opacity-30 cursor-pointer shrink-0"
                  title={settings?.gatewayTokenFull ? t.copy : t.reveal}
                >
                  {copiedKey === "dev-pass" ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <pre className="rounded-md border border-[var(--border-default)] bg-[var(--bg-code)] p-3.5 text-[12px] font-mono text-[var(--text-secondary)] overflow-x-auto leading-relaxed">
            {mcpSnippet}
          </pre>
        </div>

        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 flex flex-col min-h-0">
          <div className="flex items-center justify-between mb-3 shrink-0">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[var(--text-muted)]" />
              <h2 className="text-[14px] font-semibold text-[var(--text-heading)]">
                {t.liveActivity}
              </h2>
            </div>
            <span className="text-[11px] font-mono text-[var(--text-faint)]">{t.realtimeWs}</span>
          </div>

          {activities.length === 0 ? (
            <div className="flex-1 flex items-center justify-center py-10 text-[13px] text-[var(--text-faint)]">
              {t.noActivityYet}
            </div>
          ) : (
            <div className="relative flex-1 min-h-0">
              <div className="space-y-2 max-h-[340px] lg:max-h-none lg:absolute lg:inset-0 overflow-y-auto pr-1">
                {activities.slice(0, 20).map((item) => {
                  const dotColor =
                    item.status === "success"
                      ? "bg-emerald-500"
                      : item.status === "warning"
                        ? "bg-amber-500"
                        : item.status === "error"
                          ? "bg-red-500"
                          : "bg-sky-500";
                  return (
                    <div
                      key={item.id}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 flex items-start justify-between gap-3"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${dotColor}`} />
                        <div className="min-w-0">
                          <div className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                            {item.title}
                          </div>
                          <div className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                            {item.detail}
                          </div>
                        </div>
                      </div>
                      <span className="text-[11px] text-[var(--text-faint)] shrink-0">
                        {formatRelativeTime(item.createdAt, lang)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
