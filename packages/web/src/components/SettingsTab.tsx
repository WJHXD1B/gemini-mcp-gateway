import { useEffect, useState, type FormEvent } from "react";
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  Shield,
  Terminal,
  Zap
} from "lucide-react";
import type {
  DeviceSummary,
  ExecutionMode,
  GlobalSettings,
  PublicSettings
} from "@gemini-mcp/shared";
import { api } from "../api.js";
import { useI18n } from "../i18n.js";

interface SettingsTabProps {
  activeDevice: DeviceSummary | null;
  settings: PublicSettings | null;
  globalSettings: GlobalSettings | null;
  onSettingsUpdated: (next: PublicSettings) => void;
  onGlobalSettingsUpdated: (next: GlobalSettings) => void;
}

export function SettingsTab({
  activeDevice,
  settings,
  globalSettings,
  onSettingsUpdated,
  onGlobalSettingsUpdated
}: SettingsTabProps) {
  const { t } = useI18n();
  const [revealDeviceSecret, setRevealDeviceSecret] = useState(false);
  const [revealClientSecret, setRevealClientSecret] = useState(false);

  const [headerName, setHeaderName] = useState(settings?.gatewayHeaderName ?? "X-Gateway-Token");
  const [timeoutSec, setTimeoutSec] = useState(
    String(Math.round((settings?.commandTimeoutMs ?? 60000) / 1000))
  );
  const [customDevicePassword, setCustomDevicePassword] = useState("");

  const [currentAdminPw, setCurrentAdminPw] = useState("");
  const [newAdminPw, setNewAdminPw] = useState("");
  const [confirmAdminPw, setConfirmAdminPw] = useState("");

  const [saving, setSaving] = useState(false);
  const [rotating, setRotating] = useState<"gateway" | "client" | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (settings) {
      setHeaderName(settings.gatewayHeaderName);
      setTimeoutSec(String(Math.round(settings.commandTimeoutMs / 1000)));
    }
  }, [settings]);

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://your-worker.workers.dev";
  const clientToken = globalSettings?.clientTokenFull ?? "<CLIENT_TOKEN>";
  const gatewayToken = settings?.gatewayTokenFull ?? "<DEVICE_PASSWORD>";
  const clientCliCmd = `gemini-mcp --url ${origin} --token ${clientToken}`;

  function copy(key: string, val: string) {
    navigator.clipboard.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  async function toggleRevealDevice() {
    if (!activeDevice) return;
    const nextReveal = !revealDeviceSecret;
    const fetched = await api.getSettings(activeDevice.deviceId, nextReveal);
    onSettingsUpdated(fetched);
    setRevealDeviceSecret(nextReveal);
  }

  async function toggleRevealClient() {
    const nextReveal = !revealClientSecret;
    const fetched = await api.getGlobalSettings(nextReveal);
    onGlobalSettingsUpdated(fetched);
    setRevealClientSecret(nextReveal);
  }

  async function switchMode(mode: ExecutionMode) {
    if (!activeDevice) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const updated = await api.updateSettings(activeDevice.deviceId, { executionMode: mode });
      onSettingsUpdated(
        settings?.gatewayTokenFull
          ? { ...updated, gatewayTokenFull: settings.gatewayTokenFull }
          : updated
      );
      setMessage(`${t.msgModeSwitched}${mode}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to switch mode");
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveDevicePolicy(e: FormEvent) {
    e.preventDefault();
    if (!activeDevice) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const ms = Math.max(5, Math.min(300, Number(timeoutSec) || 60)) * 1000;
      const updated = await api.updateSettings(activeDevice.deviceId, {
        gatewayHeaderName: headerName,
        commandTimeoutMs: ms
      });
      onSettingsUpdated(
        settings?.gatewayTokenFull
          ? { ...updated, gatewayTokenFull: settings.gatewayTokenFull }
          : updated
      );
      setMessage(t.msgSettingsSaved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  }

  async function handleSetCustomDevicePassword(e: FormEvent) {
    e.preventDefault();
    if (!activeDevice || !customDevicePassword.trim()) return;
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const updated = await api.updateSettings(activeDevice.deviceId, {
        gatewayToken: customDevicePassword.trim()
      });
      setRevealDeviceSecret(true);
      onSettingsUpdated(updated);
      setCustomDevicePassword("");
      setMessage(t.msgDevicePassUpdated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update device password");
    } finally {
      setSaving(false);
    }
  }

  async function handleRotateGateway() {
    if (!activeDevice) return;
    setRotating("gateway");
    setMessage(null);
    setError(null);
    try {
      const updated = await api.rotateGatewayToken(activeDevice.deviceId);
      setRevealDeviceSecret(true);
      onSettingsUpdated(updated);
      setMessage(t.msgDevicePassRotated);
    } finally {
      setRotating(null);
    }
  }

  async function handleRotateClientToken() {
    setRotating("client");
    setMessage(null);
    setError(null);
    try {
      const updated = await api.rotateClientToken();
      setRevealClientSecret(true);
      onGlobalSettingsUpdated(updated);
      setMessage(t.msgClientTokenRotated);
    } finally {
      setRotating(null);
    }
  }

  async function handleChangeAdminPassword(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    setError(null);
    if (newAdminPw !== confirmAdminPw) {
      setError(t.msgPasswordMismatch);
      return;
    }
    setSaving(true);
    try {
      await api.changePassword(currentAdminPw, newAdminPw);
      setCurrentAdminPw("");
      setNewAdminPw("");
      setConfirmAdminPw("");
      onGlobalSettingsUpdated(await api.getGlobalSettings(revealClientSecret));
      setMessage(t.msgAdminPassUpdated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update admin password");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-4xl">
      {message && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-[13px] text-emerald-700 dark:text-emerald-300">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-[13px] text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {activeDevice && settings && (
        <>
          {/* Device Command Execution Mode */}
          <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[var(--text-heading)]">
                {t.settingsDevicePolicyTitle} · {activeDevice.name}
              </h2>
              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                {activeDevice.deviceId}
              </span>
            </div>
            <p className="text-[12px] text-[var(--text-muted)] mt-1">{t.settingsDevicePolicyDesc}</p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4">
              <button
                type="button"
                disabled={saving}
                onClick={() => switchMode("auto")}
                className={`text-left rounded-lg border p-4 transition-colors cursor-pointer ${
                  settings.executionMode === "auto"
                    ? "border-[var(--border-focus)] bg-[var(--bg-elevated)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] hover:border-[var(--border-hover)]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-heading)]">
                    <Shield className="w-4 h-4" />
                    {t.settingsModeAutoTitle}
                  </div>
                  {settings.executionMode === "auto" && (
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]">
                      {t.activeBadge}
                    </span>
                  )}
                </div>
                <p className="text-[12px] text-[var(--text-muted)] mt-2 leading-relaxed">
                  {t.settingsModeAutoBody}
                </p>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() => switchMode("bypass")}
                className={`text-left rounded-lg border p-4 transition-colors cursor-pointer ${
                  settings.executionMode === "bypass"
                    ? "border-amber-400 bg-amber-500/10"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] hover:border-[var(--border-hover)]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-heading)]">
                    <Zap className="w-4 h-4 text-amber-500" />
                    {t.settingsModeBypassTitle}
                  </div>
                  {settings.executionMode === "bypass" && (
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-amber-400 text-black">
                      {t.activeBadge}
                    </span>
                  )}
                </div>
                <p className="text-[12px] text-[var(--text-muted)] mt-2 leading-relaxed">
                  {t.settingsModeBypassBody}
                </p>
              </button>
            </div>
          </div>

          {/* Per-Device MCP Password (Gateway Token) */}
          <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-semibold text-[var(--text-heading)] flex items-center gap-2">
                  <KeyRound className="w-4 h-4" />
                  {t.devicePasswordTitle} ({activeDevice.name})
                </h2>
                <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                  <code className="font-mono">/mcp/{activeDevice.deviceId}</code>
                  {t.devicePasswordDescSuffix}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={toggleRevealDevice}
                  className="h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {revealDeviceSecret ? (
                    <EyeOff className="w-3.5 h-3.5" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                  {revealDeviceSecret ? t.hide : t.reveal}
                </button>
                <button
                  type="button"
                  disabled={rotating === "gateway"}
                  onClick={handleRotateGateway}
                  className="h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${rotating === "gateway" ? "animate-spin" : ""}`}
                  />
                  {t.rotateBtn}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 rounded border border-[var(--border-default)] bg-[var(--bg-code)] px-3 py-2.5">
              <code className="text-[12px] font-mono text-[var(--text-heading)] truncate">
                {settings.gatewayTokenFull ?? settings.gatewayTokenPreview}
              </code>
              <button
                type="button"
                disabled={!settings.gatewayTokenFull}
                onClick={() => copy("gw", gatewayToken)}
                className="text-[var(--text-muted)] hover:text-[var(--text-heading)] disabled:opacity-30 cursor-pointer shrink-0"
                title={settings.gatewayTokenFull ? t.copy : t.reveal}
              >
                {copiedKey === "gw" ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            <form
              onSubmit={handleSetCustomDevicePassword}
              className="flex flex-col sm:flex-row gap-2.5 pt-1"
            >
              <input
                type="password"
                minLength={6}
                value={customDevicePassword}
                onChange={(e) => setCustomDevicePassword(e.target.value)}
                placeholder={t.customDevicePassPlaceholder}
                className="flex-1 h-10 sm:h-9 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] font-mono text-[var(--text-heading)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--border-focus)]"
              />
              <button
                type="submit"
                disabled={saving || customDevicePassword.trim().length < 6}
                className="h-10 sm:h-9 px-4 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-heading)] text-[13px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
              >
                {t.setDevicePassBtn}
              </button>
            </form>
          </div>

          {/* Device Gateway Header & Timeout */}
          <form
            onSubmit={handleSaveDevicePolicy}
            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 space-y-4"
          >
            <h2 className="text-[14px] font-semibold text-[var(--text-heading)]">
              {t.deviceHeaderLimitsTitle}
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1.5">
                  {t.customHeaderLabel}
                </label>
                <input
                  type="text"
                  value={headerName}
                  onChange={(e) => setHeaderName(e.target.value)}
                  className="w-full h-10 sm:h-9 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] font-mono text-[var(--text-heading)] focus:outline-none focus:border-[var(--border-focus)]"
                />
                <p className="text-[11px] text-[var(--text-faint)] mt-1">{t.customHeaderHint}</p>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-[var(--text-secondary)] mb-1.5">
                  {t.commandTimeoutLabel}
                </label>
                <input
                  type="number"
                  min={5}
                  max={300}
                  value={timeoutSec}
                  onChange={(e) => setTimeoutSec(e.target.value)}
                  className="w-full h-10 sm:h-9 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] font-mono text-[var(--text-heading)] focus:outline-none focus:border-[var(--border-focus)]"
                />
                <p className="text-[11px] text-[var(--text-faint)] mt-1">{t.commandTimeoutHint}</p>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="w-full sm:w-auto h-10 sm:h-9 px-4 rounded-md bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] text-[13px] font-medium hover:bg-[var(--btn-primary-hover)] disabled:opacity-40 cursor-pointer"
              >
                {saving ? t.savingBtn : t.saveDeviceConfigBtn}
              </button>
            </div>
          </form>
        </>
      )}

      {/* Global Client Registration Token */}
      {globalSettings && (
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-[var(--text-heading)] flex items-center gap-2">
                <Terminal className="w-4 h-4" />
                {t.globalClientTokenTitle}
              </h2>
              <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                {t.globalClientTokenDesc}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleRevealClient}
                className="h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                {revealClientSecret ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
                {revealClientSecret ? t.hide : t.reveal}
              </button>
              <button
                type="button"
                disabled={rotating === "client"}
                onClick={handleRotateClientToken}
                className="h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${rotating === "client" ? "animate-spin" : ""}`}
                />
                {t.rotateBtn}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 rounded border border-[var(--border-default)] bg-[var(--bg-code)] px-3 py-2.5">
            <code className="text-[12px] font-mono text-[var(--text-heading)] truncate">
              {globalSettings.clientTokenFull ?? globalSettings.clientTokenPreview}
            </code>
            <button
              type="button"
              disabled={!globalSettings.clientTokenFull}
              onClick={() => copy("cli", clientToken)}
              className="text-[var(--text-muted)] hover:text-[var(--text-heading)] disabled:opacity-30 cursor-pointer shrink-0"
            >
              {copiedKey === "cli" ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <div>
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] mb-1.5">
              <span>{t.connectNewDeviceHint}</span>
              <button
                type="button"
                onClick={() => copy("cmd", clientCliCmd)}
                className="text-[var(--text-secondary)] hover:text-[var(--text-heading)] inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedKey === "cmd" ? (
                  <Check className="w-3 h-3 text-emerald-500" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                {t.copyCommandBtn}
              </button>
            </div>
            <pre className="rounded border border-[var(--border-default)] bg-[var(--bg-code)] px-3 py-2.5 text-[12px] font-mono text-[var(--text-secondary)] overflow-x-auto">
              {clientCliCmd}
            </pre>
          </div>
        </div>
      )}

      {/* Global WebUI Admin Password */}
      <form
        onSubmit={handleChangeAdminPassword}
        className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-5 space-y-4"
      >
        <div>
          <h2 className="text-[14px] font-semibold text-[var(--text-heading)] flex items-center gap-2">
            <Lock className="w-4 h-4" />
            {t.adminPasswordTitle}
          </h2>
          <p className="text-[12px] text-[var(--text-muted)] mt-0.5">{t.adminPasswordDesc}</p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <input
            type="password"
            required
            value={currentAdminPw}
            onChange={(e) => setCurrentAdminPw(e.target.value)}
            placeholder={t.currentPasswordPlaceholder}
            className="h-10 sm:h-9 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] text-[var(--text-heading)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--border-focus)]"
          />
          <input
            type="password"
            required
            minLength={6}
            value={newAdminPw}
            onChange={(e) => setNewAdminPw(e.target.value)}
            placeholder={t.newPasswordPlaceholder}
            className="h-10 sm:h-9 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] text-[var(--text-heading)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--border-focus)]"
          />
          <input
            type="password"
            required
            minLength={6}
            value={confirmAdminPw}
            onChange={(e) => setConfirmAdminPw(e.target.value)}
            placeholder={t.confirmPasswordPlaceholder}
            className="h-10 sm:h-9 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[13px] text-[var(--text-heading)] placeholder-[var(--text-faint)] focus:outline-none focus:border-[var(--border-focus)]"
          />
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || !currentAdminPw || !newAdminPw || !confirmAdminPw}
            className="w-full sm:w-auto h-10 sm:h-9 px-4 rounded-md bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] text-[13px] font-medium hover:bg-[var(--btn-primary-hover)] disabled:opacity-40 cursor-pointer"
          >
            {t.updateAdminPasswordBtn}
          </button>
        </div>
      </form>
    </div>
  );
}
