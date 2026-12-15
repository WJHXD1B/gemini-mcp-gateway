import type {
  ActivityRecord,
  CommandRecord,
  DeviceSummary,
  DiffRecord,
  ExecutionMode,
  GlobalSettings,
  PublicSettings,
  SkillsConfig,
  SkillsState,
  SystemStatus,
  TodoListState,
  Workspace
} from "@gemini-mcp/shared";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {})
    },
    ...init
  });

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) {
        message = body.error;
      }
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  return res.json() as Promise<T>;
}

function devBase(deviceId: string): string {
  return `/api/devices/${encodeURIComponent(deviceId)}`;
}

export const api = {
  getSession: () =>
    requestJson<{ authenticated: boolean; passwordConfigured: boolean }>("/api/auth/session"),

  login: (password: string) =>
    requestJson<{ ok: boolean }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password })
    }),

  logout: () =>
    requestJson<{ ok: boolean }>("/api/auth/logout", {
      method: "POST"
    }),

  changePassword: (currentPassword: string, newPassword: string) =>
    requestJson<{ ok: boolean }>("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword })
    }),

  getGlobalSettings: (reveal = false) =>
    requestJson<GlobalSettings>(`/api/global-settings${reveal ? "?reveal=1" : ""}`),

  rotateClientToken: () =>
    requestJson<GlobalSettings>("/api/global-settings/rotate-client-token", {
      method: "POST"
    }),

  listDevices: () => requestJson<{ devices: DeviceSummary[] }>("/api/devices"),

  deleteDevice: (deviceId: string) =>
    requestJson<{ ok: boolean }>(devBase(deviceId), {
      method: "DELETE"
    }),

  getStatus: (deviceId: string) => requestJson<SystemStatus>(`${devBase(deviceId)}/status`),

  getSettings: (deviceId: string, reveal = false) =>
    requestJson<PublicSettings>(`${devBase(deviceId)}/settings${reveal ? "?reveal=1" : ""}`),

  updateSettings: (
    deviceId: string,
    patch: {
      executionMode?: ExecutionMode;
      gatewayHeaderName?: string;
      commandTimeoutMs?: number;
      gatewayToken?: string;
    }
  ) =>
    requestJson<PublicSettings>(`${devBase(deviceId)}/settings`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),

  rotateGatewayToken: (deviceId: string) =>
    requestJson<PublicSettings>(`${devBase(deviceId)}/rotate-gateway-token`, {
      method: "POST"
    }),

  listWorkspaces: (deviceId: string) =>
    requestJson<{ workspaces: Workspace[] }>(`${devBase(deviceId)}/workspaces`),

  addWorkspace: (
    deviceId: string,
    input: { name: string; path: string; description: string }
  ) =>
    requestJson<{ workspace: Workspace }>(`${devBase(deviceId)}/workspaces`, {
      method: "POST",
      body: JSON.stringify(input)
    }),

  updateWorkspace: (
    deviceId: string,
    id: string,
    patch: { name?: string; path?: string; description?: string; enabled?: boolean }
  ) =>
    requestJson<{ workspace: Workspace }>(`${devBase(deviceId)}/workspaces/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),

  deleteWorkspace: (deviceId: string, id: string) =>
    requestJson<{ ok: boolean }>(`${devBase(deviceId)}/workspaces/${id}`, {
      method: "DELETE"
    }),

  verifyWorkspace: (deviceId: string, id: string) =>
    requestJson<{ workspace: Workspace }>(`${devBase(deviceId)}/workspaces/${id}/verify`, {
      method: "POST"
    }),

  listDiffs: (deviceId: string, limit = 100) =>
    requestJson<{ diffs: DiffRecord[] }>(`${devBase(deviceId)}/diffs?limit=${limit}`),

  revertDiff: (deviceId: string, diffId: string) =>
    requestJson<{ ok: boolean; revertedDiffId: string; diffs: DiffRecord[] }>(
      `${devBase(deviceId)}/diffs/${encodeURIComponent(diffId)}/revert`,
      { method: "POST" }
    ),

  listCommands: (deviceId: string, limit = 100) =>
    requestJson<{ commands: CommandRecord[] }>(`${devBase(deviceId)}/commands?limit=${limit}`),

  resolveCommand: (deviceId: string, id: string, decision: "allow" | "reject", reason?: string) =>
    requestJson<{ command: CommandRecord }>(`${devBase(deviceId)}/commands/${id}/${decision}`, {
      method: "POST",
      body: JSON.stringify({ reason })
    }),

  listActivities: (deviceId: string, limit = 100) =>
    requestJson<{ activities: ActivityRecord[] }>(`${devBase(deviceId)}/activities?limit=${limit}`),

  getTodoList: (deviceId: string) =>
    requestJson<{ todoList: TodoListState }>(`${devBase(deviceId)}/todos`),

  clearTodoList: (deviceId: string) =>
    requestJson<{ todoList: TodoListState }>(`${devBase(deviceId)}/todos`, {
      method: "DELETE"
    }),

  getSkills: (deviceId: string) =>
    requestJson<SkillsState>(`${devBase(deviceId)}/skills`),

  updateSkills: (deviceId: string, patch: Partial<SkillsConfig>) =>
    requestJson<SkillsState>(`${devBase(deviceId)}/skills`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),

  rescanSkills: (deviceId: string) =>
    requestJson<SkillsState>(`${devBase(deviceId)}/skills/rescan`, {
      method: "POST"
    })
};

export function formatRelativeTime(ts: number, lang: "zh" | "en" = "en"): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (lang === "zh") {
    if (diffSec < 10) return "刚刚";
    if (diffSec < 60) return `${diffSec}秒前`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}分钟前`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}小时前`;
    return new Date(ts).toLocaleString("zh-CN");
  }
  if (diffSec < 10) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleString();
}
