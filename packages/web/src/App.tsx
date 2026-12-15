import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  FileDiff,
  FolderGit2,
  Languages,
  Laptop,
  LayoutDashboard,
  ListTodo,
  LogOut,
  Moon,
  Settings,
  Sun,
  Terminal,
  Trash2
} from "lucide-react";
import type {
  ActivityRecord,
  CommandRecord,
  DeviceSummary,
  DiffRecord,
  ExecutionMode,
  GlobalSettings,
  PublicSettings,
  SkillsState,
  SystemStatus,
  TodoListState,
  UiEvent,
  Workspace
} from "@gemini-mcp/shared";
import { api } from "./api.js";
import { BrandLogo } from "./components/BrandLogo.js";
import { CommandsTab } from "./components/CommandsTab.js";
import { DiffsTab } from "./components/DiffsTab.js";
import { LoginScreen } from "./components/LoginScreen.js";
import { OverviewTab } from "./components/OverviewTab.js";
import { SettingsTab } from "./components/SettingsTab.js";
import { WorkspacesTab } from "./components/WorkspacesTab.js";
import { useI18n } from "./i18n.js";
import { useTheme } from "./theme.js";

type TabId = "overview" | "diffs" | "commands" | "workspaces" | "settings";

function emptySkills(): SkillsState {
  return {
    config: { enabled: false, autoDiscover: true, customPaths: [] },
    index: { skills: [], scannedRoots: [], updatedAt: null }
  };
}

function emptyStatus(deviceId: string): SystemStatus {
  return {
    deviceId,
    mcpPath: `/mcp/${deviceId}`,
    online: false,
    client: null,
    executionMode: "auto",
    workspaceCount: 0,
    enabledWorkspaceCount: 0,
    pendingApprovalCount: 0,
    diffCount: 0,
    commandCount: 0
  };
}

export default function App() {
  const { lang, toggleLang, t } = useI18n();
  const { theme, toggleTheme } = useTheme();

  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [passwordConfigured, setPasswordConfigured] = useState(true);
  const [tab, setTab] = useState<TabId>("overview");

  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string>(
    () => localStorage.getItem("gmcp_active_device") || ""
  );
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false);

  const [globalSettings, setGlobalSettings] = useState<GlobalSettings | null>(null);
  const [status, setStatus] = useState<SystemStatus>(emptyStatus("primary"));
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [diffs, setDiffs] = useState<DiffRecord[]>([]);
  const [commands, setCommands] = useState<CommandRecord[]>([]);
  const [activities, setActivities] = useState<ActivityRecord[]>([]);
  const [todoList, setTodoList] = useState<TodoListState>({ title: "", items: [], updatedAt: null });
  const [skills, setSkills] = useState<SkillsState>(() => emptySkills());

  const wsRef = useRef<WebSocket | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const activeDevice = devices.find((d) => d.deviceId === activeDeviceId) ?? devices[0] ?? null;
  const effectiveDeviceId = activeDevice?.deviceId ?? "";

  const loadGlobal = useCallback(async () => {
    const [devRes, gCfg] = await Promise.all([
      api.listDevices(),
      api.getGlobalSettings(false)
    ]);
    setDevices(devRes.devices);
    setGlobalSettings((prev) =>
      prev?.clientTokenFull ? { ...gCfg, clientTokenFull: prev.clientTokenFull } : gCfg
    );
    if (devRes.devices.length > 0) {
      setActiveDeviceId((current) => {
        if (current && devRes.devices.some((d) => d.deviceId === current)) {
          return current;
        }
        const preferred = devRes.devices.find((d) => d.online)?.deviceId ?? devRes.devices[0]!.deviceId;
        localStorage.setItem("gmcp_active_device", preferred);
        return preferred;
      });
    } else {
      setActiveDeviceId("");
    }
  }, []);

  const loadDeviceData = useCallback(async (devId: string) => {
    if (!devId) {
      setStatus(emptyStatus("primary"));
      setSettings(null);
      setWorkspaces([]);
      setDiffs([]);
      setCommands([]);
      setActivities([]);
      setTodoList({ title: "", items: [], updatedAt: null });
      setSkills(emptySkills());
      return;
    }
    const [st, cfg, ws, df, cmd, act, td, sk] = await Promise.all([
      api.getStatus(devId),
      api.getSettings(devId, false),
      api.listWorkspaces(devId),
      api.listDiffs(devId, 100),
      api.listCommands(devId, 100),
      api.listActivities(devId, 100),
      api.getTodoList(devId),
      api.getSkills(devId)
    ]);
    setStatus(st);
    setSettings((prev) =>
      prev && prev.deviceId === cfg.deviceId && prev.gatewayTokenFull
        ? { ...cfg, gatewayTokenFull: prev.gatewayTokenFull }
        : cfg
    );
    setWorkspaces(ws.workspaces);
    setDiffs(df.diffs);
    setCommands(cmd.commands);
    setActivities(act.activities);
    setTodoList(td.todoList);
    setSkills(sk);
  }, []);

  useEffect(() => {
    api
      .getSession()
      .then((res) => {
        setAuthenticated(res.authenticated);
        setPasswordConfigured(res.passwordConfigured);
      })
      .finally(() => setAuthChecked(true));
  }, []);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setDeviceMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    loadGlobal().catch(() => {});
    const timer = setInterval(() => {
      loadGlobal().catch(() => {});
    }, 10_000);
    return () => clearInterval(timer);
  }, [authenticated, loadGlobal]);

  useEffect(() => {
    if (!authenticated || !effectiveDeviceId) {
      return;
    }

    loadDeviceData(effectiveDeviceId).catch(() => {});

    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connectUiWs = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(
        `${proto}//${window.location.host}/ws/ui?deviceId=${encodeURIComponent(effectiveDeviceId)}`
      );
      wsRef.current = ws;

      ws.onmessage = (event) => {
        let parsed: UiEvent;
        try {
          parsed = JSON.parse(String(event.data)) as UiEvent;
        } catch {
          return;
        }

        if (parsed.type === "snapshot") {
          const snap = parsed.payload as {
            status: SystemStatus;
            workspaces: Workspace[];
            diffs: DiffRecord[];
            commands: CommandRecord[];
            activities: ActivityRecord[];
            todoList?: TodoListState;
            skills?: SkillsState;
          };
          setStatus(snap.status);
          setWorkspaces(snap.workspaces);
          setDiffs(snap.diffs);
          setCommands(snap.commands);
          setActivities(snap.activities);
          if (snap.todoList) setTodoList(snap.todoList);
          if (snap.skills) setSkills(snap.skills);
        } else if (parsed.type === "status_changed") {
          setStatus(parsed.payload as SystemStatus);
          loadGlobal().catch(() => {});
        } else if (parsed.type === "workspace_updated") {
          setWorkspaces(parsed.payload as Workspace[]);
        } else if (parsed.type === "diff_created") {
          const item = parsed.payload as DiffRecord;
          setDiffs((prev) => [item, ...prev.filter((d) => d.id !== item.id)].slice(0, 100));
        } else if (parsed.type === "diffs_updated") {
          setDiffs(parsed.payload as DiffRecord[]);
        } else if (parsed.type === "command_updated") {
          const item = parsed.payload as CommandRecord;
          setCommands((prev) => {
            const exists = prev.some((c) => c.id === item.id);
            if (!exists) return [item, ...prev].slice(0, 100);
            return prev.map((c) => (c.id === item.id ? item : c));
          });
        } else if (parsed.type === "activity_created") {
          const item = parsed.payload as ActivityRecord;
          setActivities((prev) => [item, ...prev].slice(0, 100));
        } else if (parsed.type === "todo_updated") {
          setTodoList(parsed.payload as TodoListState);
        } else if (parsed.type === "skills_updated") {
          setSkills(parsed.payload as SkillsState);
        } else if (parsed.type === "settings_updated") {
          const incoming = parsed.payload as PublicSettings;
          setSettings((prev) =>
            prev && prev.deviceId === incoming.deviceId && prev.gatewayTokenFull
              ? { ...incoming, gatewayTokenFull: prev.gatewayTokenFull }
              : incoming
          );
        }
      };

      ws.onclose = () => {
        if (!closed) {
          reconnectTimer = setTimeout(connectUiWs, 3000);
        }
      };
    };

    connectUiWs();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [authenticated, effectiveDeviceId, loadDeviceData, loadGlobal]);

  function selectDevice(deviceId: string) {
    setActiveDeviceId(deviceId);
    localStorage.setItem("gmcp_active_device", deviceId);
    setDeviceMenuOpen(false);
  }

  async function handleDeleteDevice(deviceId: string) {
    await api.deleteDevice(deviceId);
    setDeviceMenuOpen(false);
    await loadGlobal();
  }

  async function handleLogout() {
    await api.logout();
    setAuthenticated(false);
    wsRef.current?.close();
  }

  async function handleSwitchMode(mode: ExecutionMode) {
    if (!effectiveDeviceId) return;
    const updated = await api.updateSettings(effectiveDeviceId, { executionMode: mode });
    setSettings((prev) =>
      prev && prev.deviceId === updated.deviceId
        ? {
            ...updated,
            ...(prev.gatewayTokenFull ? { gatewayTokenFull: prev.gatewayTokenFull } : {})
          }
        : updated
    );
    setStatus(await api.getStatus(effectiveDeviceId));
  }

  async function handleResolveCommand(id: string, decision: "allow" | "reject") {
    if (!effectiveDeviceId) return;
    await api.resolveCommand(effectiveDeviceId, id, decision);
    const [cmds, st] = await Promise.all([
      api.listCommands(effectiveDeviceId, 100),
      api.getStatus(effectiveDeviceId)
    ]);
    setCommands(cmds.commands);
    setStatus(st);
  }

  async function handleRevertDiff(diffId: string) {
    if (!effectiveDeviceId) return;
    const res = await api.revertDiff(effectiveDeviceId, diffId);
    setDiffs(res.diffs);
    setStatus(await api.getStatus(effectiveDeviceId));
  }

  async function handleClearTodoList() {
    if (!effectiveDeviceId) return;
    const res = await api.clearTodoList(effectiveDeviceId);
    setTodoList(res.todoList);
  }

  async function handleRevealDeviceToken() {
    if (!effectiveDeviceId) return;
    const nextReveal = !settings?.gatewayTokenFull;
    setSettings(await api.getSettings(effectiveDeviceId, nextReveal));
  }

  async function handleRevealClientToken() {
    const nextReveal = !globalSettings?.clientTokenFull;
    setGlobalSettings(await api.getGlobalSettings(nextReveal));
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-[var(--bg-canvas)] flex items-center justify-center text-[13px] text-[var(--text-muted)]">
        {t.loadingGateway}
      </div>
    );
  }

  if (!authenticated) {
    return (
      <LoginScreen
        passwordConfigured={passwordConfigured}
        onAuthenticated={() => setAuthenticated(true)}
      />
    );
  }

  const primaryNav: Array<{ id: TabId; label: string; icon: typeof LayoutDashboard; badge?: number }> = [
    { id: "overview", label: t.tabOverview, icon: LayoutDashboard },
    { id: "diffs", label: t.tabDiffs, icon: FileDiff, badge: diffs.length || undefined },
    {
      id: "commands",
      label: t.tabCommands,
      icon: Terminal,
      badge: status.pendingApprovalCount || undefined
    },
    { id: "workspaces", label: t.tabWorkspaces, icon: FolderGit2 }
  ];

  const systemNav: Array<{ id: TabId; label: string; icon: typeof LayoutDashboard; badge?: number }> = [
    { id: "settings", label: t.tabSettings, icon: Settings }
  ];

  const allTabs = [...primaryNav, ...systemNav];
  const currentTabLabel = allTabs.find((item) => item.id === tab)?.label ?? t.tabOverview;

  const renderSidebarButton = (item: (typeof allTabs)[number]) => {
    const Icon = item.icon;
    const active = tab === item.id;
    return (
      <button
        key={item.id}
        type="button"
        onClick={() => setTab(item.id)}
        className={`w-full flex items-center justify-between px-3 py-2 rounded-md text-[13px] font-medium border transition-colors cursor-pointer ${
          active
            ? "bg-[var(--bg-hover)] border-[var(--border-default)] text-[var(--text-heading)]"
            : "border-transparent text-[var(--text-muted)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-subtle-hover)]"
        }`}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <Icon className="w-4 h-4 shrink-0" />
          <span className="truncate">{item.label}</span>
        </span>
        {item.badge !== undefined && (
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono leading-none ${
              item.id === "commands" && status.pendingApprovalCount > 0
                ? "bg-amber-400 text-black font-semibold"
                : "bg-[var(--bg-pill)] text-[var(--text-secondary)]"
            }`}
          >
            {item.badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex">
      {/* Desktop Left Sidebar */}
      <aside className="hidden md:flex md:w-[228px] shrink-0 h-screen sticky top-0 border-r border-[var(--border-default)] bg-[var(--bg-surface)] flex-col">
        {/* Brand Header */}
        <div className="h-14 px-4 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogo className="w-4 h-4 text-[var(--text-heading)] shrink-0" />
            <span className="text-[13px] font-semibold tracking-tight text-[var(--text-heading)] truncate">
              gemini-agent-mcp
            </span>
          </div>
          {activeDevice && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium border shrink-0 ${
                status.online
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                  : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400"
              }`}
            >
              {status.online ? t.online : t.offline}
            </span>
          )}
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 px-3 py-3 space-y-1 overflow-y-auto">
          {primaryNav.map(renderSidebarButton)}

          <div className="pt-4 pb-1 px-3 text-[11px] font-medium text-[var(--text-faint)] uppercase tracking-wider">
            {t.navSectionSystem}
          </div>
          {systemNav.map(renderSidebarButton)}
        </nav>

        {/* Sidebar Footer */}
        <div className="p-3 border-t border-[var(--border-subtle)] space-y-2.5">
          <div className="px-2.5 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center gap-2 text-[11px] text-[var(--text-secondary)]">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                activeDevice
                  ? status.online
                    ? "bg-emerald-500 animate-pulse"
                    : "bg-red-500"
                  : "bg-[var(--text-faint)]"
              }`}
            />
            <span className="truncate">
              {activeDevice ? (status.online ? t.realtimeOnline : t.deviceOffline) : t.noDevices}
            </span>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full h-8 px-3 rounded-md border border-[var(--border-default)] bg-[var(--bg-canvas)] text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:border-[var(--border-hover)] inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{t.lockSignOut}</span>
          </button>
        </div>
      </aside>

      {/* Right Workspace Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="h-14 border-b border-[var(--border-default)] bg-[var(--bg-header)] backdrop-blur sticky top-0 z-20 px-4 sm:px-6 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogo className="w-5 h-5 text-[var(--text-heading)] shrink-0 md:hidden" />
            <h1 className="hidden md:block text-[15px] font-semibold tracking-tight text-[var(--text-heading)] truncate">
              {currentTabLabel}
            </h1>

            {/* Device Switcher Dropdown (inline in topbar) */}
            <div className="relative min-w-0 md:ml-2" ref={menuRef}>
              <button
                type="button"
                onClick={() => setDeviceMenuOpen((v) => !v)}
                className="h-8 px-2.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--border-hover)] inline-flex items-center gap-2 text-[12px] text-[var(--text-heading)] max-w-[175px] sm:max-w-[240px] cursor-pointer"
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    activeDevice
                      ? status.online
                        ? "bg-emerald-500"
                        : "bg-red-500"
                      : "bg-[var(--text-faint)]"
                  }`}
                />
                <span className="truncate font-medium">
                  {activeDevice ? activeDevice.name : t.noDevices}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              </button>

              {deviceMenuOpen && (
                <div className="absolute left-0 mt-1.5 w-72 rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] shadow-xl dark:shadow-2xl py-1.5 z-40">
                  <div className="px-3 py-1.5 text-[11px] font-medium text-[var(--text-muted)] uppercase tracking-wider">
                    {t.registeredDevices} ({devices.length})
                  </div>
                  {devices.length === 0 ? (
                    <div className="px-3 py-3 text-[12px] text-[var(--text-faint)]">
                      {t.noDevicesConnectedYet}
                    </div>
                  ) : (
                    <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border-subtle)]">
                      {devices.map((dev) => {
                        const selected = dev.deviceId === effectiveDeviceId;
                        return (
                          <div
                            key={dev.deviceId}
                            className={`px-3 py-2 flex items-center justify-between gap-2 ${
                              selected ? "bg-[var(--bg-hover)]" : "hover:bg-[var(--bg-subtle-hover)]"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => selectDevice(dev.deviceId)}
                              className="flex-1 min-w-0 text-left flex items-center gap-2 cursor-pointer"
                            >
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                  dev.online ? "bg-emerald-500" : "bg-red-500"
                                }`}
                              />
                              <div className="min-w-0">
                                <div className="text-[12px] font-medium text-[var(--text-heading)] truncate flex items-center gap-1.5">
                                  <Laptop className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                                  <span className="truncate">{dev.name}</span>
                                  {dev.clientVersion && (
                                    <span className="px-1.5 py-0.5 rounded text-[9px] font-mono bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[var(--text-muted)] shrink-0">
                                      {dev.clientVersion}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10px] font-mono text-[var(--text-muted)] truncate">
                                  {dev.deviceId} · {dev.platform}
                                </div>
                              </div>
                            </button>
                            {!dev.online && (
                              <button
                                type="button"
                                onClick={() => handleDeleteDevice(dev.deviceId)}
                                className="p-1 text-[var(--text-faint)] hover:text-red-500 cursor-pointer"
                                title={t.removeOfflineDevice}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {todoList.items.length > 0 && (
              <button
                type="button"
                onClick={() => setTab("overview")}
                title={todoList.title || t.taskProgressTitle}
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-mono border border-sky-500/35 bg-sky-500/10 text-sky-600 dark:text-sky-400 hover:bg-sky-500/15 cursor-pointer"
              >
                <ListTodo className="w-3 h-3" />
                <span>
                  {todoList.items.filter((i) => i.status === "completed").length}/{todoList.items.length}
                </span>
              </button>
            )}
            {activeDevice && (
              <span
                className={`hidden sm:inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-mono border ${
                  status.executionMode === "auto"
                    ? "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                }`}
              >
                {t.modePrefix}
                {status.executionMode}
              </span>
            )}

            <button
              type="button"
              onClick={toggleLang}
              title={t.switchLang}
              className="h-8 px-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:border-[var(--border-hover)] inline-flex items-center gap-1 cursor-pointer"
            >
              <Languages className="w-3.5 h-3.5" />
              <span>{lang === "zh" ? "EN" : "中"}</span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              title={theme === "dark" ? t.switchThemeLight : t.switchThemeDark}
              className="h-8 w-8 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:border-[var(--border-hover)] inline-flex items-center justify-center cursor-pointer"
            >
              {theme === "dark" ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>

            <button
              onClick={handleLogout}
              className="md:hidden h-8 px-2 rounded-md border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-muted)] hover:text-[var(--text-heading)] hover:border-[var(--border-hover)] inline-flex items-center justify-center cursor-pointer"
              title={t.signOut}
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        {/* Main Content */}
        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 pt-5 pb-24 md:py-6">
          {tab === "overview" && (
            <OverviewTab
              activeDevice={activeDevice}
              status={status}
              settings={settings}
              globalSettings={globalSettings}
              activities={activities}
              todoList={todoList}
              onRevealDeviceToken={handleRevealDeviceToken}
              onRevealClientToken={handleRevealClientToken}
              onSwitchMode={handleSwitchMode}
              onClearTodoList={handleClearTodoList}
              onNavigate={setTab}
            />
          )}
          {tab === "diffs" && (
            <DiffsTab
              diffs={diffs}
              clientOnline={status.online}
              onRevertDiff={handleRevertDiff}
            />
          )}
          {tab === "commands" && (
            <CommandsTab commands={commands} onResolveCommand={handleResolveCommand} />
          )}
          {tab === "workspaces" &&
            (effectiveDeviceId ? (
              <WorkspacesTab
                deviceId={effectiveDeviceId}
                workspaces={workspaces}
                skills={skills}
                clientOnline={status.online}
                onSkillsUpdated={setSkills}
                onRefresh={() => loadDeviceData(effectiveDeviceId)}
              />
            ) : (
              <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] py-16 text-center text-[13px] text-[var(--text-muted)]">
                {t.connectDeviceFirstWs}
              </div>
            ))}
          {tab === "settings" && (
            <SettingsTab
              activeDevice={activeDevice}
              settings={settings}
              globalSettings={globalSettings}
              onSettingsUpdated={setSettings}
              onGlobalSettingsUpdated={setGlobalSettings}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--border-default)] bg-[var(--bg-header)] backdrop-blur pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-5 h-14">
          {allTabs.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`relative flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors cursor-pointer ${
                  active ? "text-[var(--text-heading)]" : "text-[var(--text-muted)]"
                }`}
              >
                <div className="relative">
                  <Icon className="w-4 h-4" />
                  {item.badge !== undefined && (
                    <span
                      className={`absolute -top-1.5 -right-2.5 min-w-[14px] h-[14px] px-1 rounded-full text-[9px] font-mono flex items-center justify-center ${
                        item.id === "commands" && status.pendingApprovalCount > 0
                          ? "bg-amber-400 text-black font-semibold"
                          : "bg-[var(--bg-pill)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {item.badge > 99 ? "99+" : item.badge}
                    </span>
                  )}
                </div>
                <span className="truncate max-w-full px-1">{item.label}</span>
                {active && (
                  <span className="absolute top-0 inset-x-3 h-[2px] bg-[var(--text-heading)] rounded-full" />
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
