import {
  constantTimeEquals,
  parseCookies,
  resolveSessionSecret,
  SESSION_COOKIE_NAME,
  verifySessionCookie
} from "./auth.js";
import type { Env } from "./env.js";
import type { RegistryHub } from "./registry-hub.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded =
      input.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (input.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function getOAuthSigningKey(env: Env): Promise<CryptoKey> {
  const secret = resolveSessionSecret(env.SESSION_SECRET, env.ADMIN_PASSWORD);
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(`oauth::${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function signPayload(payload: object, env: Env): Promise<string> {
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await getOAuthSigningKey(env);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64));
  return `${payloadB64}.${toBase64Url(new Uint8Array(sig))}`;
}

async function verifyPayload<T>(token: string, env: Env): Promise<T | null> {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payloadB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  const sigBytes = fromBase64Url(sigB64);
  const payloadBytes = fromBase64Url(payloadB64);
  if (!sigBytes || !payloadBytes) return null;

  const key = await getOAuthSigningKey(env);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes as BufferSource,
    encoder.encode(payloadB64)
  );
  if (!valid) return null;

  try {
    return JSON.parse(decoder.decode(payloadBytes)) as T;
  } catch {
    return null;
  }
}

export async function digestPrefix(secret: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  const bytes = new Uint8Array(buf);
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

interface OAuthCodePayload {
  kind: "code";
  deviceId: string;
  scopeMode?: "single" | "all";
  pwVersion?: number;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource: string;
  gwDigest: string;
  exp: number;
}

interface OAuthTokenPayload {
  kind: "access" | "refresh";
  deviceId: string;
  scopeMode?: "single" | "all";
  pwVersion?: number;
  clientId: string;
  gwDigest: string;
  exp: number;
}

export async function verifyOAuthAccessToken(
  token: string,
  expectedDeviceId: string,
  currentGatewayToken: string,
  env: Env,
  currentAdminPwVersion?: number
): Promise<boolean> {
  if (!token.startsWith("gmcp_oauth_")) {
    return false;
  }
  const raw = token.slice("gmcp_oauth_".length);
  const payload = await verifyPayload<OAuthTokenPayload>(raw, env);
  if (!payload || payload.kind !== "access") {
    return false;
  }
  if (payload.exp <= Math.floor(Date.now() / 1000)) {
    return false;
  }
  if (payload.scopeMode === "all") {
    return (
      typeof payload.pwVersion === "number" &&
      typeof currentAdminPwVersion === "number" &&
      payload.pwVersion === currentAdminPwVersion
    );
  }
  if (payload.deviceId !== expectedDeviceId) {
    return false;
  }
  const expectedDigest = await digestPrefix(currentGatewayToken);
  return constantTimeEquals(payload.gwDigest, expectedDigest);
}

export function getPublicOrigin(request: Request, url: URL): string {
  const fwdProto = request.headers.get("X-Forwarded-Proto")?.split(",")[0]?.trim();
  const fwdHost = request.headers.get("X-Forwarded-Host")?.split(",")[0]?.trim();
  if (fwdProto && fwdHost) {
    return `${fwdProto}://${fwdHost}`;
  }
  if (fwdProto) {
    return `${fwdProto}://${url.host}`;
  }
  return url.origin;
}

export function buildWwwAuthenticateHeader(origin: string, deviceId?: string): string {
  const resourceMetaUrl = deviceId
    ? `${origin}/.well-known/oauth-protected-resource/mcp/${encodeURIComponent(deviceId)}`
    : `${origin}/.well-known/oauth-protected-resource`;
  return `Bearer resource_metadata="${resourceMetaUrl}"`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function extractDeviceIdFromResource(resource: string | null): string | null {
  if (!resource) return null;
  try {
    const parsed = new URL(resource);
    const match = parsed.pathname.match(/^\/mcp\/([a-zA-Z0-9_-]{3,64})$/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function matchHostPattern(hostname: string, pattern: string): boolean {
  const host = hostname.toLowerCase();
  const pat = pattern.trim().toLowerCase();
  if (!pat) return false;
  if (pat.startsWith("*.")) {
    const suffix = pat.slice(1); // includes leading dot
    return host.length > suffix.length && host.endsWith(suffix);
  }
  return host === pat;
}

function isAllowedRedirectUri(raw: string, allowedHostsRaw?: string): boolean {
  try {
    const u = new URL(raw);
    if (
      u.protocol === "http:" &&
      (u.hostname === "localhost" || u.hostname === "127.0.0.1")
    ) {
      return true;
    }
    if (u.protocol !== "https:") {
      return false;
    }
    if (allowedHostsRaw && allowedHostsRaw.trim().length > 0) {
      const patterns = allowedHostsRaw
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      if (patterns.length > 0) {
        return patterns.some((pat) => matchHostPattern(u.hostname, pat));
      }
    }
    return true;
  } catch {
    return false;
  }
}

function renderConsentPage(params: {
  formAction: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  resource: string;
  devices: Array<{ deviceId: string; name: string; online: boolean }>;
  selectedDeviceId: string;
  hasAdminSession: boolean;
  allowAllChecked: boolean;
  isZh: boolean;
  error?: string;
}): string {
  let redirectHost = params.redirectUri;
  try {
    redirectHost = new URL(params.redirectUri).host;
  } catch {
    // keep raw
  }

  const zh = params.isZh;
  const listedDevices = [...params.devices];
  if (
    params.selectedDeviceId &&
    !listedDevices.some((d) => d.deviceId === params.selectedDeviceId)
  ) {
    listedDevices.unshift({
      deviceId: params.selectedDeviceId,
      name: params.selectedDeviceId,
      online: false
    });
  }
  const deviceOptions =
    listedDevices.length > 0
      ? listedDevices
          .map(
            (d) =>
              `<option value="${escapeHtml(d.deviceId)}" ${
                d.deviceId === params.selectedDeviceId ? "selected" : ""
              }>${escapeHtml(d.name)} (${escapeHtml(d.deviceId)}) — ${
                d.online ? (zh ? "在线" : "Online") : zh ? "离线" : "Offline"
              }</option>`
          )
          .join("")
      : `<option value="${escapeHtml(params.selectedDeviceId || "primary")}">${escapeHtml(
          params.selectedDeviceId || "primary"
        )}</option>`;

  return `<!doctype html>
<html lang="${zh ? "zh-CN" : "en"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${zh ? "授权 MCP 访问" : "Authorize MCP Access"} · Gemini MCP Gateway</title>
  <style>
    :root {
      --bg: #000;
      --card: #0a0a0a;
      --border: #262626;
      --border-subtle: #1f1f1f;
      --fg: #ededed;
      --fg-muted: #888;
      --fg-label: #a1a1aa;
      --input-bg: #000;
      --btn-bg: #fff;
      --btn-fg: #000;
      --btn-hover: #e5e5e5;
      --err-bg: rgba(239, 68, 68, 0.12);
      --err-border: rgba(239, 68, 68, 0.35);
      --err-fg: #fca5a5;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #fff;
        --card: #fafafa;
        --border: #e5e5e5;
        --border-subtle: #ededed;
        --fg: #171717;
        --fg-muted: #71717a;
        --fg-label: #52525b;
        --input-bg: #fff;
        --btn-bg: #171717;
        --btn-fg: #fff;
        --btn-hover: #27272a;
        --err-bg: rgba(239, 68, 68, 0.08);
        --err-border: rgba(239, 68, 68, 0.35);
        --err-fg: #b91c1c;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: var(--bg);
      color: var(--fg);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 24px;
    }
    .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 18px; font-weight: 600; font-size: 15px; color: var(--fg); }
    h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
    p { margin: 0 0 18px; font-size: 13px; color: var(--fg-muted); line-height: 1.5; }
    label { display: block; font-size: 12px; color: var(--fg-label); margin-bottom: 6px; font-weight: 500; }
    select, input[type="password"] {
      width: 100%;
      height: 40px;
      padding: 0 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--input-bg);
      color: var(--fg);
      font-size: 13px;
      margin-bottom: 16px;
    }
    select:focus, input:focus { outline: none; border-color: var(--fg); }
    .meta {
      background: var(--input-bg);
      border: 1px solid var(--border-subtle);
      border-radius: 6px;
      padding: 10px 12px;
      font-size: 12px;
      color: var(--fg-label);
      margin-bottom: 16px;
      word-break: break-all;
    }
    .error {
      background: var(--err-bg);
      border: 1px solid var(--err-border);
      color: var(--err-fg);
      border-radius: 6px;
      padding: 10px 12px;
      font-size: 12px;
      margin-bottom: 16px;
    }
    .actions { display: flex; flex-direction: row-reverse; gap: 10px; }
    .scope-check {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      margin: -4px 0 16px;
      font-size: 12px;
      color: var(--fg-label);
      font-weight: 400;
      line-height: 1.45;
      cursor: pointer;
    }
    .scope-check input[type="checkbox"] {
      margin: 2px 0 0;
      accent-color: var(--btn-bg);
      flex-shrink: 0;
    }
    button {
      flex: 1;
      height: 40px;
      border-radius: 6px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .deny { background: var(--input-bg); color: var(--fg-label); border: 1px solid var(--border); }
    .allow { background: var(--btn-bg); color: var(--btn-fg); border: none; }
    .allow:hover { background: var(--btn-hover); }
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path d="M8.5 4.5H6C4.89543 4.5 4 5.39543 4 6.5V17.5C4 18.6046 4.89543 19.5 6 19.5H8.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
        <path d="M15.5 4.5H18C19.1046 4.5 20 5.39543 20 6.5V17.5C20 18.6046 19.1046 19.5 18 19.5H15.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
        <path d="M12 6.5C12.5 9.4 14.6 11.5 17.5 12C14.6 12.5 12.5 14.6 12 17.5C11.5 14.6 9.4 12.5 6.5 12C9.4 11.5 11.5 9.4 12 6.5Z" fill="currentColor"/>
      </svg>
      <span>${zh ? "Gemini MCP 网关" : "Gemini MCP Gateway"}</span>
    </div>
    <h1>${zh ? "授权 MCP 连接" : "Authorize MCP Connection"}</h1>
    <p>${
      zh
        ? `来自 <strong>${escapeHtml(redirectHost)}</strong> 的应用正在请求通过 MCP 工具访问你的本地设备。`
        : `An application at <strong>${escapeHtml(redirectHost)}</strong> is requesting MCP tool access to your local device.`
    }</p>

    <div class="meta">
      <div><strong>${zh ? "客户端 ID：" : "Client ID:"}</strong> ${escapeHtml(params.clientId || (zh ? "(动态注册)" : "(dynamic)"))}</div>
      ${params.resource ? `<div><strong>${zh ? "目标资源：" : "Resource:"}</strong> ${escapeHtml(params.resource)}</div>` : ""}
    </div>

    ${params.error ? `<div class="error">${escapeHtml(params.error)}</div>` : ""}

    <form method="POST" action="${escapeHtml(params.formAction)}">
      <input type="hidden" name="client_id" value="${escapeHtml(params.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(params.state)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(params.codeChallengeMethod)}" />
      <input type="hidden" name="resource" value="${escapeHtml(params.resource)}" />

      <label for="device_id">${zh ? "授权目标设备" : "Target Device"}</label>
      <select id="device_id" name="device_id">${deviceOptions}</select>

      <label class="scope-check">
        <input type="checkbox" name="scope_mode" value="all" ${params.allowAllChecked ? "checked" : ""} />
        <span>${
          zh
            ? "允许此授权访问当前网关下的所有设备（避免 Gemini 等客户端按域名覆盖多设备 OAuth Token；仅在使用管理员密码或 WebUI 管理员会话时生效）"
            : "Authorize all devices on this gateway (prevents host-level OAuth token overwrite across multiple devices; applies with admin password or WebUI admin session)"
        }</span>
      </label>

      ${
        params.hasAdminSession
          ? `<div class="meta">${zh ? "已通过当前 WebUI 管理员会话自动验证。" : "Authenticated via active WebUI admin session."}</div>`
          : `<label for="password">${zh ? "设备密码或管理员密码" : "Device Password or Admin Password"}</label>
             <input id="password" name="password" type="password" required autofocus placeholder="${zh ? "输入设备 gatewayToken 或管理员密码" : "Enter gatewayToken or admin password"}" />`
      }

      <div class="actions">
        <button type="submit" name="decision" value="allow" class="allow">${zh ? "同意授权" : "Authorize"}</button>
        <button type="submit" name="decision" value="deny" class="deny" formnovalidate>${zh ? "取消" : "Cancel"}</button>
      </div>
    </form>
  </div>
</body>
</html>`;
}

export async function handleOAuthAndMetadata(
  request: Request,
  env: Env,
  registry: DurableObjectStub<RegistryHub>,
  url: URL,
  corsHeaders: HeadersInit
): Promise<Response | null> {
  const origin = getPublicOrigin(request, url);
  const path = url.pathname;

  // RFC 9728 Protected Resource Metadata (root or resource-suffixed)
  if (
    request.method === "GET" &&
    (path === "/.well-known/oauth-protected-resource" ||
      path.startsWith("/.well-known/oauth-protected-resource/"))
  ) {
    const suffix = path.slice("/.well-known/oauth-protected-resource".length);
    const resource = suffix && suffix !== "/" ? `${origin}${suffix}` : `${origin}/mcp`;
    const mcpDeviceMatch = suffix.match(/^\/mcp\/([a-zA-Z0-9_-]{3,64})\/?$/);
    const authorizationServer = mcpDeviceMatch?.[1]
      ? `${origin}/oauth/d/${encodeURIComponent(mcpDeviceMatch[1])}`
      : origin;
    return Response.json(
      {
        resource,
        authorization_servers: [authorizationServer],
        bearer_methods_supported: ["header"],
        scopes_supported: ["mcp:tools", "mcp:resources"]
      },
      { headers: corsHeaders }
    );
  }

  // RFC 8414 Authorization Server Metadata & OpenID Configuration (root, path-suffixed, or per-device)
  const wellKnownAuthMatch =
    path.match(/^\/oauth\/d\/([a-zA-Z0-9_-]{3,64})\/\.well-known\/(?:oauth-authorization-server|openid-configuration)(?:\/.*)?$/) ??
    path.match(/^\/\.well-known\/(?:oauth-authorization-server|openid-configuration)(?:\/(.*))?$/);
  if (request.method === "GET" && wellKnownAuthMatch) {
    let scopedDeviceId: string | null = null;
    if (path.startsWith("/oauth/d/")) {
      scopedDeviceId = wellKnownAuthMatch[1] ?? null;
    } else if (wellKnownAuthMatch[1]) {
      const sub = `/${wellKnownAuthMatch[1]}`;
      const devFromSub =
        sub.match(/^\/oauth\/d\/([a-zA-Z0-9_-]{3,64})(?:\/|$)/)?.[1] ??
        sub.match(/^\/mcp\/([a-zA-Z0-9_-]{3,64})(?:\/|$)/)?.[1] ??
        null;
      scopedDeviceId = devFromSub;
    }
    const issuerBase = scopedDeviceId
      ? `${origin}/oauth/d/${encodeURIComponent(scopedDeviceId)}`
      : origin;
    const oauthBase = scopedDeviceId
      ? `${origin}/oauth/d/${encodeURIComponent(scopedDeviceId)}`
      : `${origin}/oauth`;
    return Response.json(
      {
        issuer: issuerBase,
        authorization_endpoint: `${oauthBase}/authorize`,
        token_endpoint: `${oauthBase}/token`,
        registration_endpoint: `${oauthBase}/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
        token_endpoint_auth_methods_supported: [
          "client_secret_post",
          "client_secret_basic",
          "none"
        ],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: ["mcp:tools", "mcp:resources"]
      },
      { headers: corsHeaders }
    );
  }

  const perDeviceOAuthMatch = path.match(/^\/oauth\/d\/([a-zA-Z0-9_-]{3,64})\/(register|authorize|token)$/);
  const pathDeviceId = perDeviceOAuthMatch?.[1] ?? null;
  const oauthAction = perDeviceOAuthMatch?.[2]
    ? perDeviceOAuthMatch[2]
    : path === "/oauth/register"
      ? "register"
      : path === "/oauth/authorize"
        ? "authorize"
        : path === "/oauth/token"
          ? "token"
          : null;

  // RFC 7591 Dynamic Client Registration
  if (oauthAction === "register" && request.method === "POST") {
    let body: Record<string, unknown> = {};
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return Response.json({ error: "invalid_client_metadata" }, { status: 400, headers: corsHeaders });
    }
    const clientId = `dcr_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    return Response.json(
      {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: typeof body.client_name === "string" ? body.client_name : "MCP Client",
        redirect_uris: Array.isArray(body.redirect_uris) ? body.redirect_uris : [],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none"
      },
      { status: 201, headers: corsHeaders }
    );
  }

  if (oauthAction === "authorize") {
    const isZh = (request.headers.get("Accept-Language") ?? "").toLowerCase().includes("zh");
    const cookies = parseCookies(request.headers.get("Cookie"));
    const sessionSecret = resolveSessionSecret(env.SESSION_SECRET, env.ADMIN_PASSWORD);
    const pwVersion = await registry.getPasswordVersion();
    const hasAdminSession = await verifySessionCookie(
      cookies[SESSION_COOKIE_NAME],
      sessionSecret,
      pwVersion
    );

    const devices = await registry.listDevices();
    const formAction = pathDeviceId
      ? `/oauth/d/${encodeURIComponent(pathDeviceId)}/authorize`
      : "/oauth/authorize";

    if (request.method === "GET") {
      const responseType = url.searchParams.get("response_type") ?? "";
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      const clientId = url.searchParams.get("client_id") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const codeChallenge = url.searchParams.get("code_challenge") ?? "";
      const codeChallengeMethod = url.searchParams.get("code_challenge_method") ?? "S256";
      const resource = url.searchParams.get("resource") ?? "";

      if (responseType !== "code") {
        return new Response("Unsupported response_type (expected 'code')", { status: 400 });
      }
      if (!isAllowedRedirectUri(redirectUri, env.OAUTH_ALLOWED_REDIRECT_HOSTS)) {
        return new Response("Invalid or unsupported redirect_uri", { status: 400 });
      }

      const fromResource = extractDeviceIdFromResource(resource);
      const fromClient = devices.find((d) => d.deviceId === clientId)?.deviceId ?? null;
      const selectedDeviceId = pathDeviceId ?? fromResource ?? fromClient ?? devices[0]?.deviceId ?? "primary";

      const html = renderConsentPage({
        formAction,
        clientId,
        redirectUri,
        state,
        codeChallenge,
        codeChallengeMethod,
        resource,
        devices,
        selectedDeviceId,
        hasAdminSession,
        allowAllChecked: devices.length > 1,
        isZh
      });
      return new Response(html, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
      });
    }

    if (request.method === "POST") {
      const form = await request.formData();
      const decision = String(form.get("decision") ?? "allow");
      const redirectUri = String(form.get("redirect_uri") ?? "");
      const clientId = String(form.get("client_id") ?? "");
      const state = String(form.get("state") ?? "");
      const codeChallenge = String(form.get("code_challenge") ?? "");
      const codeChallengeMethod = String(form.get("code_challenge_method") ?? "S256");
      const resource = String(form.get("resource") ?? "");
      const deviceId = String(form.get("device_id") ?? pathDeviceId ?? "primary");
      const password = String(form.get("password") ?? "");
      const wantsAllDevices = String(form.get("scope_mode") ?? "") === "all";

      if (!isAllowedRedirectUri(redirectUri, env.OAUTH_ALLOWED_REDIRECT_HOSTS)) {
        return new Response("Invalid redirect_uri", { status: 400 });
      }

      const redirectTarget = new URL(redirectUri);
      if (decision === "deny") {
        redirectTarget.searchParams.set("error", "access_denied");
        if (state) redirectTarget.searchParams.set("state", state);
        return Response.redirect(redirectTarget.toString(), 302);
      }

      const hub = env.RELAY_HUB.getByName(deviceId);
      const secrets = await hub.getAuthSecrets();

      let authorized = hasAdminSession;
      let usedAdminAuth = hasAdminSession;
      if (!authorized && password) {
        const adminCheck = await registry.verifyAdminPassword(password);
        if (adminCheck.ok) {
          authorized = true;
          usedAdminAuth = true;
        } else {
          authorized = await constantTimeEquals(password, secrets.gatewayToken);
        }
      }

      if (!authorized) {
        const html = renderConsentPage({
          formAction,
          clientId,
          redirectUri,
          state,
          codeChallenge,
          codeChallengeMethod,
          resource,
          devices,
          selectedDeviceId: deviceId,
          hasAdminSession: false,
          allowAllChecked: wantsAllDevices,
          isZh,
          error: isZh
            ? "设备密码或管理员密码错误。"
            : "Invalid device password or admin password."
        });
        return new Response(html, {
          status: 401,
          headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
        });
      }

      const scopeMode: "single" | "all" = usedAdminAuth && wantsAllDevices ? "all" : "single";
      const gwDigest = await digestPrefix(secrets.gatewayToken);
      const codePayload: OAuthCodePayload = {
        kind: "code",
        deviceId,
        scopeMode,
        ...(scopeMode === "all" ? { pwVersion } : {}),
        clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        resource,
        gwDigest,
        exp: Math.floor(Date.now() / 1000) + 300
      };
      const code = await signPayload(codePayload, env);
      redirectTarget.searchParams.set("code", code);
      if (state) redirectTarget.searchParams.set("state", state);
      return Response.redirect(redirectTarget.toString(), 302);
    }
  }

  if (oauthAction === "token" && request.method === "POST") {
    const params = new URLSearchParams();
    const contentType = request.headers.get("Content-Type") ?? "";
    if (contentType.includes("application/json")) {
      const json = (await request.json()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(json)) {
        if (typeof v === "string") params.set(k, v);
      }
    } else {
      const text = await request.text();
      for (const [k, v] of new URLSearchParams(text).entries()) {
        params.set(k, v);
      }
    }

    // Parse optional HTTP Basic client credentials
    let clientId = params.get("client_id") ?? "";
    let clientSecret = params.get("client_secret") ?? "";
    const basic = request.headers.get("Authorization")?.match(/^Basic\s+(.+)$/i);
    if (basic?.[1]) {
      try {
        const decoded = atob(basic[1]);
        const idx = decoded.indexOf(":");
        if (idx >= 0) {
          clientId = clientId || decodeURIComponent(decoded.slice(0, idx));
          clientSecret = clientSecret || decodeURIComponent(decoded.slice(idx + 1));
        }
      } catch {
        // ignore malformed basic header
      }
    }

    const grantType = params.get("grant_type") ?? "";

    if (grantType === "authorization_code") {
      const code = params.get("code") ?? "";
      const redirectUri = params.get("redirect_uri") ?? "";
      const codeVerifier = params.get("code_verifier") ?? "";
      const payload = await verifyPayload<OAuthCodePayload>(code, env);
      if (!payload || payload.kind !== "code" || payload.exp <= Math.floor(Date.now() / 1000)) {
        return Response.json(
          { error: "invalid_grant", error_description: "Invalid or expired authorization code" },
          { status: 400, headers: corsHeaders }
        );
      }
      if (payload.redirectUri && redirectUri && payload.redirectUri !== redirectUri) {
        return Response.json(
          { error: "invalid_grant", error_description: "redirect_uri mismatch" },
          { status: 400, headers: corsHeaders }
        );
      }
      if (payload.codeChallenge) {
        if (!codeVerifier) {
          return Response.json(
            { error: "invalid_grant", error_description: "Missing code_verifier" },
            { status: 400, headers: corsHeaders }
          );
        }
        const hashed = await crypto.subtle.digest("SHA-256", encoder.encode(codeVerifier));
        const computed = toBase64Url(new Uint8Array(hashed));
        if (computed !== payload.codeChallenge) {
          return Response.json(
            { error: "invalid_grant", error_description: "PKCE verification failed" },
            { status: 400, headers: corsHeaders }
          );
        }
      }

      const hub = env.RELAY_HUB.getByName(payload.deviceId);
      const secrets = await hub.getAuthSecrets();
      if (clientSecret && !clientId.startsWith("dcr_")) {
        let okSecret = await constantTimeEquals(clientSecret, secrets.gatewayToken);
        if (!okSecret && payload.scopeMode === "all") {
          const adminCheck = await registry.verifyAdminPassword(clientSecret);
          okSecret = adminCheck.ok;
        }
        if (!okSecret) {
          return Response.json(
            { error: "invalid_client", error_description: "Invalid client_secret" },
            { status: 401, headers: corsHeaders }
          );
        }
      }

      const scopeMode: "single" | "all" = payload.scopeMode === "all" ? "all" : "single";
      const gwDigest = await digestPrefix(secrets.gatewayToken);
      const now = Math.floor(Date.now() / 1000);
      const accessToken = `gmcp_oauth_${await signPayload(
        {
          kind: "access",
          deviceId: payload.deviceId,
          scopeMode,
          ...(scopeMode === "all" && payload.pwVersion !== undefined ? { pwVersion: payload.pwVersion } : {}),
          clientId: clientId || payload.clientId,
          gwDigest,
          exp: now + 60 * 60 * 24 * 7
        } satisfies OAuthTokenPayload,
        env
      )}`;
      const refreshToken = `gmcp_rt_${await signPayload(
        {
          kind: "refresh",
          deviceId: payload.deviceId,
          scopeMode,
          ...(scopeMode === "all" && payload.pwVersion !== undefined ? { pwVersion: payload.pwVersion } : {}),
          clientId: clientId || payload.clientId,
          gwDigest,
          exp: now + 60 * 60 * 24 * 30
        } satisfies OAuthTokenPayload,
        env
      )}`;

      return Response.json(
        {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 60 * 60 * 24 * 7,
          refresh_token: refreshToken,
          scope: "mcp:tools mcp:resources"
        },
        { headers: { ...corsHeaders, "Cache-Control": "no-store" } }
      );
    }

    if (grantType === "refresh_token") {
      const rt = params.get("refresh_token") ?? "";
      if (!rt.startsWith("gmcp_rt_")) {
        return Response.json({ error: "invalid_grant" }, { status: 400, headers: corsHeaders });
      }
      const payload = await verifyPayload<OAuthTokenPayload>(rt.slice("gmcp_rt_".length), env);
      if (!payload || payload.kind !== "refresh" || payload.exp <= Math.floor(Date.now() / 1000)) {
        return Response.json({ error: "invalid_grant" }, { status: 400, headers: corsHeaders });
      }
      const hub = env.RELAY_HUB.getByName(payload.deviceId);
      const secrets = await hub.getAuthSecrets();
      const currentDigest = await digestPrefix(secrets.gatewayToken);
      const scopeMode: "single" | "all" = payload.scopeMode === "all" ? "all" : "single";
      if (scopeMode === "all") {
        const currentPwVer = await registry.getPasswordVersion();
        if (typeof payload.pwVersion !== "number" || payload.pwVersion !== currentPwVer) {
          return Response.json(
            { error: "invalid_grant", error_description: "Admin password was rotated" },
            { status: 400, headers: corsHeaders }
          );
        }
      } else if (!(await constantTimeEquals(payload.gwDigest, currentDigest))) {
        return Response.json(
          { error: "invalid_grant", error_description: "Device password was rotated" },
          { status: 400, headers: corsHeaders }
        );
      }

      const now = Math.floor(Date.now() / 1000);
      const accessToken = `gmcp_oauth_${await signPayload(
        {
          kind: "access",
          deviceId: payload.deviceId,
          scopeMode,
          ...(scopeMode === "all" && payload.pwVersion !== undefined ? { pwVersion: payload.pwVersion } : {}),
          clientId: payload.clientId,
          gwDigest: currentDigest,
          exp: now + 60 * 60 * 24 * 7
        } satisfies OAuthTokenPayload,
        env
      )}`;
      return Response.json(
        {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 60 * 60 * 24 * 7,
          refresh_token: rt,
          scope: "mcp:tools mcp:resources"
        },
        { headers: { ...corsHeaders, "Cache-Control": "no-store" } }
      );
    }

    if (grantType === "client_credentials") {
      const targetDeviceId = clientId || extractDeviceIdFromResource(params.get("resource")) || "";
      if (!targetDeviceId || !clientSecret) {
        return Response.json({ error: "invalid_client" }, { status: 401, headers: corsHeaders });
      }
      const hub = env.RELAY_HUB.getByName(targetDeviceId);
      const secrets = await hub.getAuthSecrets();
      if (!(await constantTimeEquals(clientSecret, secrets.gatewayToken))) {
        return Response.json({ error: "invalid_client" }, { status: 401, headers: corsHeaders });
      }
      const gwDigest = await digestPrefix(secrets.gatewayToken);
      const now = Math.floor(Date.now() / 1000);
      const accessToken = `gmcp_oauth_${await signPayload(
        {
          kind: "access",
          deviceId: targetDeviceId,
          clientId: targetDeviceId,
          gwDigest,
          exp: now + 60 * 60 * 24 * 7
        } satisfies OAuthTokenPayload,
        env
      )}`;
      return Response.json(
        {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 60 * 60 * 24 * 7,
          scope: "mcp:tools mcp:resources"
        },
        { headers: { ...corsHeaders, "Cache-Control": "no-store" } }
      );
    }

    return Response.json({ error: "unsupported_grant_type" }, { status: 400, headers: corsHeaders });
  }

  return null;
}
