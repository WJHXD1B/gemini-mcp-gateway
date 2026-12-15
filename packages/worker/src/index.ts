import type { ExecutionMode } from "@gemini-mcp/shared";
import {
  SESSION_COOKIE_NAME,
  buildLogoutCookieHeader,
  buildSessionSetCookieHeader,
  constantTimeEquals,
  parseCookies,
  resolveSessionSecret,
  signSessionCookie,
  verifySessionCookie
} from "./auth.js";
import type { Env } from "./env.js";
import { handleMcpRequest } from "./mcp.js";
import { getPublicOrigin, handleOAuthAndMetadata } from "./oauth.js";
import { RegistryHub } from "./registry-hub.js";
import { RelayHub } from "./relay-hub.js";

export { RegistryHub, RelayHub };

function getCorsHeaders(request: Request): HeadersInit {
  const origin = request.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": origin ?? "*",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-Gateway-Token, X-API-Key, X-Device-Id, Mcp-Session-Id, Mcp-Protocol-Version, Mcp-Method, Mcp-Name",
    "Access-Control-Expose-Headers": "Mcp-Session-Id",
    "Access-Control-Allow-Credentials": "true"
  };
}

function sanitizeDeviceId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^[a-zA-Z0-9_-]{3,64}$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

async function isAuthenticatedRequest(
  request: Request,
  env: Env,
  registry: DurableObjectStub<RegistryHub>
): Promise<boolean> {
  const cookies = parseCookies(request.headers.get("Cookie"));
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) {
    return false;
  }
  const secret = resolveSessionSecret(env.SESSION_SECRET, env.ADMIN_PASSWORD);
  const pwVersion = await registry.getPasswordVersion();
  return verifySessionCookie(token, secret, pwVersion);
}

async function handleDeviceScopedApi(
  request: Request,
  hub: DurableObjectStub<RelayHub>,
  deviceId: string,
  subPath: string,
  url: URL
): Promise<Response> {
  if (subPath === "/status" && request.method === "GET") {
    return Response.json(await hub.getStatus(deviceId));
  }

  if (subPath === "/settings" && request.method === "GET") {
    const reveal = url.searchParams.get("reveal") === "1";
    return Response.json(await hub.getSettings(reveal, deviceId));
  }

  if (subPath === "/settings" && request.method === "PATCH") {
    const body = (await request.json()) as {
      executionMode?: ExecutionMode;
      gatewayHeaderName?: string;
      commandTimeoutMs?: number;
      gatewayToken?: string;
    };
    try {
      const updated = await hub.updateSettings(body);
      return Response.json(updated);
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Invalid settings" },
        { status: 400 }
      );
    }
  }

  if (subPath === "/rotate-gateway-token" && request.method === "POST") {
    return Response.json(await hub.rotateGatewayToken());
  }

  if (subPath === "/workspaces" && request.method === "GET") {
    return Response.json({ workspaces: await hub.listWorkspaces() });
  }

  if (subPath === "/workspaces" && request.method === "POST") {
    const body = (await request.json()) as {
      name?: string;
      path?: string;
      description?: string;
    };
    if (!body.path || typeof body.path !== "string" || !body.path.trim()) {
      return Response.json({ error: "Workspace path is required" }, { status: 400 });
    }
    try {
      const ws = await hub.addWorkspace({
        name: typeof body.name === "string" ? body.name : "",
        path: body.path,
        description: typeof body.description === "string" ? body.description : ""
      });
      return Response.json({ workspace: ws }, { status: 201 });
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Failed to add workspace" },
        { status: 400 }
      );
    }
  }

  const wsVerifyMatch = subPath.match(/^\/workspaces\/([^/]+)\/verify$/);
  if (wsVerifyMatch?.[1] && request.method === "POST") {
    try {
      const ws = await hub.verifyWorkspace(wsVerifyMatch[1]);
      return Response.json({ workspace: ws });
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Verification failed" },
        { status: 400 }
      );
    }
  }

  const wsItemMatch = subPath.match(/^\/workspaces\/([^/]+)$/);
  if (wsItemMatch?.[1]) {
    const id = wsItemMatch[1];
    if (request.method === "PATCH") {
      const body = (await request.json()) as {
        name?: string;
        path?: string;
        description?: string;
        enabled?: boolean;
      };
      const updated = await hub.updateWorkspace(id, body);
      if (!updated) {
        return Response.json({ error: "Workspace not found" }, { status: 404 });
      }
      return Response.json({ workspace: updated });
    }
    if (request.method === "DELETE") {
      const deleted = await hub.deleteWorkspace(id);
      if (!deleted) {
        return Response.json({ error: "Workspace not found" }, { status: 404 });
      }
      return Response.json({ ok: true });
    }
  }

  if (subPath === "/diffs" && request.method === "GET") {
    const limit = Number(url.searchParams.get("limit") ?? "100") || 100;
    return Response.json({ diffs: await hub.listDiffs(limit) });
  }

  const diffRevertMatch = subPath.match(/^\/diffs\/([^/]+)\/revert$/);
  if (diffRevertMatch?.[1] && request.method === "POST") {
    try {
      const result = await hub.revertDiff(decodeURIComponent(diffRevertMatch[1]));
      return Response.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("not found")
        ? 404
        : msg.includes("No local client")
          ? 503
          : 400;
      return Response.json({ error: msg }, { status });
    }
  }

  if (subPath === "/commands" && request.method === "GET") {
    const limit = Number(url.searchParams.get("limit") ?? "100") || 100;
    return Response.json({ commands: await hub.listCommands(limit) });
  }

  const cmdResolveMatch = subPath.match(/^\/commands\/([^/]+)\/(allow|reject)$/);
  if (cmdResolveMatch?.[1] && cmdResolveMatch[2] && request.method === "POST") {
    const decision = cmdResolveMatch[2] as "allow" | "reject";
    let reason: string | undefined;
    try {
      const body = (await request.json()) as { reason?: string };
      reason = body.reason;
    } catch {
      // optional body
    }
    const updated = await hub.resolvePendingCommand(cmdResolveMatch[1], decision, reason);
    if (!updated) {
      return Response.json({ error: "Command not found" }, { status: 404 });
    }
    return Response.json({ command: updated });
  }

  if (subPath === "/activities" && request.method === "GET") {
    const limit = Number(url.searchParams.get("limit") ?? "100") || 100;
    return Response.json({ activities: await hub.listActivities(limit) });
  }

  if (subPath === "/todos" && request.method === "GET") {
    return Response.json({ todoList: await hub.getTodoList() });
  }

  if (subPath === "/todos" && request.method === "DELETE") {
    return Response.json({ todoList: await hub.manageTodoList({ action: "clear" }) });
  }

  if (subPath === "/skills" && request.method === "GET") {
    return Response.json(await hub.getSkillsState());
  }

  if (subPath === "/skills" && request.method === "PATCH") {
    const body = (await request.json()) as {
      enabled?: boolean;
      autoDiscover?: boolean;
      customPaths?: string[];
    };
    return Response.json(await hub.updateSkillsConfig(body));
  }

  if (subPath === "/skills/rescan" && request.method === "POST") {
    try {
      return Response.json(await hub.rescanSkills(true));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to rescan skills";
      const status = msg.includes("No local client") ? 503 : 400;
      return Response.json({ error: msg }, { status });
    }
  }

  return Response.json({ error: "Not Found" }, { status: 404 });
}

async function handleApiRequest(
  request: Request,
  env: Env,
  registry: DurableObjectStub<RegistryHub>,
  url: URL
): Promise<Response> {
  const path = url.pathname;

  if (path === "/api/health" && request.method === "GET") {
    return Response.json({ ok: true, service: "gemini-mcp-gateway" });
  }

  if (path === "/api/auth/session" && request.method === "GET") {
    const [authenticated, passwordConfigured] = await Promise.all([
      isAuthenticatedRequest(request, env, registry),
      registry.isPasswordConfigured()
    ]);
    return Response.json({ authenticated, passwordConfigured });
  }

  if (path === "/api/auth/login" && request.method === "POST") {
    let body: { password?: unknown };
    try {
      body = (await request.json()) as { password?: unknown };
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const password = typeof body.password === "string" ? body.password : "";
    const result = await registry.verifyAdminPassword(password);
    if (!result.configured) {
      return Response.json(
        { error: "ADMIN_PASSWORD is not configured on the Worker" },
        { status: 500 }
      );
    }
    if (!result.ok) {
      return Response.json({ error: "Invalid password" }, { status: 401 });
    }

    const secret = resolveSessionSecret(env.SESSION_SECRET, env.ADMIN_PASSWORD);
    const cookieVal = await signSessionCookie(secret, result.passwordVersion);
    return Response.json(
      { ok: true },
      {
        status: 200,
        headers: {
          "Set-Cookie": buildSessionSetCookieHeader(cookieVal, request.url)
        }
      }
    );
  }

  if (path === "/api/auth/logout" && request.method === "POST") {
    return Response.json(
      { ok: true },
      {
        status: 200,
        headers: {
          "Set-Cookie": buildLogoutCookieHeader(request.url)
        }
      }
    );
  }

  // All subsequent /api/* routes require authenticated WebUI session
  const authenticated = await isAuthenticatedRequest(request, env, registry);
  if (!authenticated) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (path === "/api/auth/change-password" && request.method === "POST") {
    let body: { currentPassword?: unknown; newPassword?: unknown };
    try {
      body = (await request.json()) as { currentPassword?: unknown; newPassword?: unknown };
    } catch {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const res = await registry.changeAdminPassword(currentPassword, newPassword);
    if (!res.ok || !res.passwordVersion) {
      return Response.json({ error: res.error ?? "Failed to update password" }, { status: 400 });
    }
    const secret = resolveSessionSecret(env.SESSION_SECRET, env.ADMIN_PASSWORD);
    const cookieVal = await signSessionCookie(secret, res.passwordVersion);
    return Response.json(
      { ok: true },
      {
        status: 200,
        headers: {
          "Set-Cookie": buildSessionSetCookieHeader(cookieVal, request.url)
        }
      }
    );
  }

  if (path === "/api/global-settings" && request.method === "GET") {
    const reveal = url.searchParams.get("reveal") === "1";
    return Response.json(await registry.getGlobalSettings(reveal));
  }

  if (path === "/api/global-settings/rotate-client-token" && request.method === "POST") {
    return Response.json(await registry.rotateClientToken());
  }

  if (path === "/api/devices" && request.method === "GET") {
    const devices = await registry.listDevices();
    return Response.json({ devices });
  }

  const deviceDeleteMatch = path.match(/^\/api\/devices\/([^/]+)$/);
  if (deviceDeleteMatch?.[1] && request.method === "DELETE") {
    const deviceId = sanitizeDeviceId(decodeURIComponent(deviceDeleteMatch[1]));
    if (!deviceId) {
      return Response.json({ error: "Invalid device ID" }, { status: 400 });
    }
    const hub = env.RELAY_HUB.getByName(deviceId);
    await hub.disconnectAllSockets();
    const deleted = await registry.deleteDevice(deviceId);
    if (!deleted) {
      return Response.json({ error: "Device not found" }, { status: 404 });
    }
    return Response.json({ ok: true });
  }

  const deviceScopedMatch = path.match(/^\/api\/devices\/([^/]+)(\/.*)$/);
  if (deviceScopedMatch?.[1] && deviceScopedMatch[2]) {
    const deviceId = sanitizeDeviceId(decodeURIComponent(deviceScopedMatch[1]));
    if (!deviceId) {
      return Response.json({ error: "Invalid device ID" }, { status: 400 });
    }
    const hub = env.RELAY_HUB.getByName(deviceId);
    return handleDeviceScopedApi(request, hub, deviceId, deviceScopedMatch[2], url);
  }

  return Response.json({ error: "Not Found" }, { status: 404 });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const corsHeaders = getCorsHeaders(request);

    if (
      request.method === "OPTIONS" &&
      (url.pathname === "/mcp" ||
        url.pathname.startsWith("/mcp/") ||
        url.pathname.startsWith("/api/") ||
        url.pathname.startsWith("/.well-known/") ||
        url.pathname.startsWith("/oauth/"))
    ) {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const registry = env.REGISTRY_HUB.getByName("global");

    if (
      url.pathname.startsWith("/.well-known/oauth-") ||
      url.pathname === "/.well-known/openid-configuration" ||
      url.pathname.startsWith("/.well-known/openid-configuration/") ||
      url.pathname.startsWith("/oauth/")
    ) {
      const oauthRes = await handleOAuthAndMetadata(request, env, registry, url, corsHeaders);
      if (oauthRes) {
        return oauthRes;
      }
    }

    // Dedicated per-device MCP endpoint: /mcp/:deviceId
    const mcpDeviceMatch = url.pathname.match(/^\/mcp\/([^/]+)\/?$/);
    if (mcpDeviceMatch?.[1]) {
      const deviceId = sanitizeDeviceId(decodeURIComponent(mcpDeviceMatch[1]));
      if (!deviceId) {
        return Response.json({ error: "Invalid device ID in MCP URL" }, { status: 400, headers: corsHeaders });
      }
      const hub = env.RELAY_HUB.getByName(deviceId);
      return handleMcpRequest(request, hub, corsHeaders, env, deviceId);
    }

    // Legacy / single-device fallback /mcp
    if (url.pathname === "/mcp" || url.pathname === "/mcp/") {
      const explicitId = sanitizeDeviceId(
        request.headers.get("X-Device-Id") ?? url.searchParams.get("deviceId")
      );
      let targetDeviceId = explicitId;
      if (!targetDeviceId) {
        const devices = await registry.listDevices();
        if (devices.length === 1) {
          targetDeviceId = devices[0]!.deviceId;
        } else if (devices.length > 1) {
          return Response.json(
            {
              error:
                "Multiple devices are registered. Use the device-specific endpoint /mcp/<deviceId>."
            },
            { status: 400, headers: corsHeaders }
          );
        } else {
          targetDeviceId = "primary";
        }
      }
      const hub = env.RELAY_HUB.getByName(targetDeviceId);
      return handleMcpRequest(request, hub, corsHeaders, env, targetDeviceId);
    }

    if (url.pathname === "/ws/client") {
      const expectedClientToken = await registry.getClientToken();
      const presented =
        request.headers.get("X-Client-Token")?.trim() ||
        url.searchParams.get("token")?.trim() ||
        "";
      if (!presented || !expectedClientToken) {
        return new Response("Unauthorized: missing client token", { status: 401 });
      }
      const valid = await constantTimeEquals(presented, expectedClientToken);
      if (!valid) {
        return new Response("Unauthorized: invalid client token", { status: 401 });
      }

      const deviceId =
        sanitizeDeviceId(request.headers.get("X-Device-Id") ?? url.searchParams.get("deviceId")) ??
        `dev_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const hub = env.RELAY_HUB.getByName(deviceId);

      const publicOrigin = getPublicOrigin(request, url);

      const forwardedHeaders = new Headers(request.headers);
      forwardedHeaders.set("X-Device-Id", deviceId);
      forwardedHeaders.set("X-Public-Origin", publicOrigin);
      const forwardedRequest = new Request(request, { headers: forwardedHeaders });
      return hub.fetch(forwardedRequest);
    }

    if (url.pathname === "/ws/ui") {
      const authenticated = await isAuthenticatedRequest(request, env, registry);
      if (!authenticated) {
        return new Response("Unauthorized", { status: 401 });
      }
      const deviceId = sanitizeDeviceId(url.searchParams.get("deviceId")) ?? "primary";
      const hub = env.RELAY_HUB.getByName(deviceId);
      const forwardedHeaders = new Headers(request.headers);
      forwardedHeaders.set("X-Device-Id", deviceId);
      const forwardedRequest = new Request(request, { headers: forwardedHeaders });
      return hub.fetch(forwardedRequest);
    }

    if (url.pathname.startsWith("/api/")) {
      return handleApiRequest(request, env, registry, url);
    }

    return env.ASSETS.fetch(request);
  }
};
