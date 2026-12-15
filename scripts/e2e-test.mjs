import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const WORKER_PORT = 18787;
const BASE_URL = `http://127.0.0.1:${WORKER_PORT}`;
const ADMIN_PASSWORD = "dev-admin-pass";
const NEW_ADMIN_PASSWORD = "new-admin-pass-2026";
const CLIENT_TOKEN = "gcli_dev_client_token_replace_me";
const ROOT_DIR = path.resolve(import.meta.dirname, "..");

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHealth(timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(300);
  }
  throw new Error("Worker did not become healthy in time");
}

async function waitForConfigCreds(configPath, expectedToken, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(configPath)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
        if (cfg.deviceId && cfg.mcpUrl && cfg.gatewayToken) {
          if (!expectedToken || cfg.gatewayToken === expectedToken) {
            return cfg;
          }
        }
      } catch {
        // retry
      }
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for credentials in ${configPath}`);
}

async function mcpCall(mcpUrl, method, params = {}, token) {
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 100000),
      method,
      params
    })
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}

function killProcessTree(proc) {
  if (!proc?.pid) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
}

async function run() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-mcp-e2e-"));
  const tempWs1 = path.join(tempRoot, "ws1");
  const tempWs2 = path.join(tempRoot, "ws2");
  fs.mkdirSync(tempWs1, { recursive: true });
  fs.mkdirSync(tempWs2, { recursive: true });
  const cfgPath1 = path.join(tempRoot, "client1.json");
  const cfgPath2 = path.join(tempRoot, "client2.json");
  const wranglerPersist = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-mcp-wrangler-"));

  let workerProc;
  let clientProc1;
  let clientProc2;

  try {
    console.log("1. Starting wrangler dev...");
    workerProc = spawn(
      "npx",
      ["wrangler", "dev", "--port", String(WORKER_PORT), "--persist-to", wranglerPersist],
      {
        cwd: path.join(ROOT_DIR, "packages/worker"),
        detached: true,
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
    workerProc.stderr.on("data", (d) => {
      const s = d.toString();
      if (s.includes("ERROR")) process.stderr.write(`[worker] ${s}`);
    });

    await waitForHealth();
    console.log("   Worker healthy.");

    console.log("2. Connecting two independent local clients (Go binary + Node bundle)...");
    clientProc1 = spawn(
      path.join(ROOT_DIR, "packages/client-go/dist/gemini-mcp"),
      [
        "--config",
        cfgPath1,
        "--url",
        BASE_URL,
        "--token",
        CLIENT_TOKEN,
        "--name",
        "device-alpha"
      ],
      { cwd: ROOT_DIR, detached: true, stdio: ["ignore", "pipe", "pipe"] }
    );

    clientProc2 = spawn(
      path.join(ROOT_DIR, "packages/client/dist/gemini-mcp.cjs"),
      [
        "--config",
        cfgPath2,
        "--url",
        BASE_URL,
        "--token",
        CLIENT_TOKEN,
        "--name",
        "device-beta"
      ],
      { cwd: ROOT_DIR, detached: true, stdio: ["ignore", "pipe", "pipe"] }
    );

    const cfg1 = await waitForConfigCreds(cfgPath1);
    const cfg2 = await waitForConfigCreds(cfgPath2);
    assert.notEqual(cfg1.deviceId, cfg2.deviceId);
    assert.notEqual(cfg1.gatewayToken, cfg2.gatewayToken);
    assert.equal(cfg1.mcpUrl, `${BASE_URL}/mcp/${cfg1.deviceId}`);
    assert.equal(cfg2.mcpUrl, `${BASE_URL}/mcp/${cfg2.deviceId}`);
    console.log(`   Device 1: ${cfg1.deviceId} -> ${cfg1.mcpUrl}`);
    console.log(`   Device 2: ${cfg2.deviceId} -> ${cfg2.mcpUrl}`);

    console.log("3. Testing WebUI login & multi-device list...");
    const loginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: ADMIN_PASSWORD })
    });
    assert.equal(loginRes.status, 200);
    let cookieHeader = loginRes.headers.get("set-cookie").split(";")[0];

    const devsRes = await fetch(`${BASE_URL}/api/devices`, {
      headers: { Cookie: cookieHeader }
    });
    const { devices } = await devsRes.json();
    assert.equal(devices.length, 2);
    assert.ok(devices.every((d) => d.online));
    assert.ok(devices.every((d) => d.clientVersion === "v0.1.8"));

    console.log("4. Verifying per-device token isolation & custom password update...");
    const crossAuth = await mcpCall(cfg2.mcpUrl, "initialize", {}, cfg1.gatewayToken);
    assert.equal(crossAuth.status, 401);

    // Update Device 1's password from WebUI and verify client config auto-updates
    const customDevicePass = "custom-dev1-secret-999";
    const patchDevRes = await fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({ gatewayToken: customDevicePass })
    });
    assert.equal(patchDevRes.status, 200);
    const syncedCfg1 = await waitForConfigCreds(cfgPath1, customDevicePass);
    assert.equal(syncedCfg1.gatewayToken, customDevicePass);

    // Old token for device 1 should now fail; new custom password succeeds
    const oldTokRes = await mcpCall(cfg1.mcpUrl, "initialize", {}, cfg1.gatewayToken);
    assert.equal(oldTokRes.status, 401);
    const newTokRes = await mcpCall(cfg1.mcpUrl, "initialize", { protocolVersion: "2025-11-25" }, customDevicePass);
    assert.equal(newTokRes.status, 200);

    console.log("4b. Testing Gemini Web OAuth 2.1 discovery + PKCE flow...");
    const unauthMcpRes = await fetch(cfg1.mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })
    });
    assert.equal(unauthMcpRes.status, 401);
    const wwwAuth = unauthMcpRes.headers.get("www-authenticate") ?? "";
    const metaMatch = wwwAuth.match(/resource_metadata="([^"]+)"/);
    assert.ok(metaMatch?.[1], "Expected WWW-Authenticate resource_metadata header");

    const prmRes = await fetch(metaMatch[1]);
    assert.equal(prmRes.status, 200);
    const prm = await prmRes.json();
    assert.equal(prm.resource, cfg1.mcpUrl);
    assert.equal(prm.authorization_servers[0], `${BASE_URL}/oauth/d/${cfg1.deviceId}`);

    const asRes = await fetch(`${BASE_URL}/.well-known/oauth-authorization-server/oauth/d/${cfg1.deviceId}`);
    assert.equal(asRes.status, 200);
    const asMeta = await asRes.json();
    assert.equal(asMeta.issuer, `${BASE_URL}/oauth/d/${cfg1.deviceId}`);
    assert.equal(asMeta.authorization_endpoint, `${BASE_URL}/oauth/d/${cfg1.deviceId}/authorize`);
    assert.equal(asMeta.token_endpoint, `${BASE_URL}/oauth/d/${cfg1.deviceId}/token`);
    assert.equal(asMeta.registration_endpoint, `${BASE_URL}/oauth/d/${cfg1.deviceId}/register`);

    const directAsRes = await fetch(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`);
    assert.equal(directAsRes.status, 200);
    assert.equal((await directAsRes.json()).issuer, `${BASE_URL}/oauth/d/${cfg1.deviceId}`);

    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const redirectUri = "https://gemini.google.com/oauth/callback";

    const authPageRes = await fetch(
      `${asMeta.authorization_endpoint}?response_type=code&client_id=${encodeURIComponent(cfg1.deviceId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${challenge}&code_challenge_method=S256&state=xyz&resource=${encodeURIComponent(cfg1.mcpUrl)}`
    );
    assert.equal(authPageRes.status, 200);
    const authHtml = await authPageRes.text();
    assert.ok(
      authHtml.indexOf('value="allow"') !== -1 &&
        authHtml.indexOf('value="deny"') !== -1 &&
        authHtml.indexOf('value="allow"') < authHtml.indexOf('value="deny"')
    );
    assert.ok(authHtml.includes("formnovalidate"));

    const suffixedAsRes = await fetch(
      `${prm.authorization_servers[0]}/.well-known/oauth-authorization-server/mcp/${cfg1.deviceId}`
    );
    assert.equal(suffixedAsRes.status, 200);
    const suffixedAsMeta = await suffixedAsRes.json();
    assert.ok(suffixedAsMeta.authorization_endpoint);

    const trailingMcpRes = await fetch(`${cfg1.mcpUrl}/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })
    });
    assert.equal(trailingMcpRes.status, 401);
    assert.ok(trailingMcpRes.headers.get("www-authenticate")?.includes("resource_metadata="));

    const form = new FormData();
    form.set("decision", "allow");
    form.set("client_id", cfg1.deviceId);
    form.set("redirect_uri", redirectUri);
    form.set("state", "xyz");
    form.set("code_challenge", challenge);
    form.set("code_challenge_method", "S256");
    form.set("resource", cfg1.mcpUrl);
    form.set("device_id", cfg1.deviceId);
    form.set("password", customDevicePass);

    const authPostRes = await fetch(asMeta.authorization_endpoint, {
      method: "POST",
      body: form,
      redirect: "manual"
    });
    assert.equal(authPostRes.status, 302);
    const callbackUrl = new URL(authPostRes.headers.get("location"));
    const authCode = callbackUrl.searchParams.get("code");
    assert.ok(authCode);
    assert.equal(callbackUrl.searchParams.get("state"), "xyz");

    const tokenRes = await fetch(asMeta.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        redirect_uri: redirectUri,
        client_id: cfg1.deviceId,
        client_secret: customDevicePass,
        code_verifier: verifier
      })
    });
    assert.equal(tokenRes.status, 200);
    const tokenJson = await tokenRes.json();
    assert.ok(tokenJson.access_token.startsWith("gmcp_oauth_"));

    const oauthInit = await mcpCall(cfg1.mcpUrl, "initialize", { protocolVersion: "2025-11-25" }, tokenJson.access_token);
    assert.equal(oauthInit.status, 200);
    const oauthCross = await mcpCall(cfg2.mcpUrl, "initialize", {}, tokenJson.access_token);
    assert.equal(oauthCross.status, 401);

    // Multi-device admin-scoped OAuth authorization (prevents token overwrite on host-cached clients)
    const adminVerifier = crypto.randomBytes(32).toString("base64url");
    const adminChallenge = crypto.createHash("sha256").update(adminVerifier).digest("base64url");
    const adminForm = new FormData();
    adminForm.set("decision", "allow");
    adminForm.set("client_id", "dcr_multi_device_client");
    adminForm.set("redirect_uri", redirectUri);
    adminForm.set("state", "multi");
    adminForm.set("code_challenge", adminChallenge);
    adminForm.set("code_challenge_method", "S256");
    adminForm.set("resource", cfg1.mcpUrl);
    adminForm.set("device_id", cfg1.deviceId);
    adminForm.set("scope_mode", "all");
    adminForm.set("password", ADMIN_PASSWORD);

    const adminAuthPost = await fetch(asMeta.authorization_endpoint, {
      method: "POST",
      body: adminForm,
      redirect: "manual"
    });
    assert.equal(adminAuthPost.status, 302);
    const adminCode = new URL(adminAuthPost.headers.get("location")).searchParams.get("code");
    const adminTokenRes = await fetch(asMeta.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: adminCode,
        redirect_uri: redirectUri,
        client_id: "dcr_multi_device_client",
        code_verifier: adminVerifier
      })
    });
    assert.equal(adminTokenRes.status, 200);
    const adminTokenJson = await adminTokenRes.json();
    assert.ok(adminTokenJson.access_token.startsWith("gmcp_oauth_"));

    assert.equal(
      (await mcpCall(cfg1.mcpUrl, "initialize", { protocolVersion: "2025-11-25" }, adminTokenJson.access_token)).status,
      200
    );
    assert.equal(
      (await mcpCall(cfg2.mcpUrl, "initialize", { protocolVersion: "2025-11-25" }, adminTokenJson.access_token)).status,
      200
    );

    console.log("5. Testing WebUI admin password change...");
    const chgPwRes = await fetch(`${BASE_URL}/api/auth/change-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({ currentPassword: ADMIN_PASSWORD, newPassword: NEW_ADMIN_PASSWORD })
    });
    assert.equal(chgPwRes.status, 200);
    const oldCookie = cookieHeader;
    cookieHeader = chgPwRes.headers.get("set-cookie").split(";")[0];

    // Old session cookie & admin-scoped OAuth token should be invalidated after password change
    const oldSessionCheck = await fetch(`${BASE_URL}/api/devices`, {
      headers: { Cookie: oldCookie }
    });
    assert.equal(oldSessionCheck.status, 401);
    assert.equal(
      (await mcpCall(cfg1.mcpUrl, "initialize", {}, adminTokenJson.access_token)).status,
      401
    );
    assert.equal(
      (await mcpCall(cfg2.mcpUrl, "initialize", {}, adminTokenJson.access_token)).status,
      401
    );

    // Login with new password succeeds
    const relogin = await fetch(`${BASE_URL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: NEW_ADMIN_PASSWORD })
    });
    assert.equal(relogin.status, 200);

    console.log("6. Registering workspace on Device 1 & testing MCP file/diff tools...");
    const addWsRes = await fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/workspaces`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({ name: "e2e-ws", path: tempWs1, description: "Device 1 WS" })
    });
    assert.equal(addWsRes.status, 201);
    const { workspace } = await addWsRes.json();
    assert.equal(workspace.existsOnClient, true);

    const targetFile = path.join(tempWs1, "hello.ts");
    const writeRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "write_file", arguments: { path: targetFile, content: "export const v = 1;\n" } },
      customDevicePass
    );
    assert.equal(writeRes.body.result.isError, undefined);

    const editRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "edit_file", arguments: { path: targetFile, target: "1", replacement: "2" } },
      customDevicePass
    );
    assert.equal(editRes.body.result.isError, undefined);

    const readRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "read_file", arguments: { path: targetFile } },
      customDevicePass
    );
    assert.ok(JSON.parse(readRes.body.result.content[0].text).content.includes("v = 2"));

    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const pngFile = path.join(tempWs1, "pixel.png");
    fs.writeFileSync(pngFile, Buffer.from(pngBase64, "base64"));
    const pngRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "read_file", arguments: { path: pngFile } },
      customDevicePass
    );
    assert.equal(pngRes.body.result.isError, undefined);
    const pngImageBlock = pngRes.body.result.content.find((b) => b.type === "image");
    assert.ok(pngImageBlock);
    assert.equal(pngImageBlock.mimeType, "image/png");
    assert.equal(pngImageBlock.data, pngBase64);

    const pdfBuf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n", "utf8");
    const pdfFile = path.join(tempWs1, "sample.pdf");
    fs.writeFileSync(pdfFile, pdfBuf);
    const pdfRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "read_file", arguments: { path: pdfFile } },
      customDevicePass
    );
    assert.equal(pdfRes.body.result.isError, undefined);
    const pdfBlock = pdfRes.body.result.content.find((b) => b.type === "resource");
    assert.ok(pdfBlock);
    assert.equal(pdfBlock.resource.mimeType, "application/pdf");
    assert.equal(pdfBlock.resource.blob, pdfBuf.toString("base64"));

    const binFile = path.join(tempWs1, "raw.bin");
    fs.writeFileSync(binFile, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02]));
    const binRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "read_file", arguments: { path: binFile } },
      customDevicePass
    );
    assert.equal(binRes.body.result.isError, true);

    const grepRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "grep_search", arguments: { path: tempWs1, query: "v = 2" } },
      customDevicePass
    );
    assert.equal(JSON.parse(grepRes.body.result.content[0].text).count, 1);

    const escapeRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "read_file", arguments: { path: "/etc/passwd" } },
      customDevicePass
    );
    assert.equal(escapeRes.body.result.isError, true);

    const diffsRes = await fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/diffs`, {
      headers: { Cookie: cookieHeader }
    });
    const { diffs } = await diffsRes.json();
    assert.equal(diffs.length, 2);
    assert.equal(diffs[0].canRevert, true);

    // Revert the latest edit diff and verify targetFile returns to "v = 1"
    const revertRes = await fetch(
      `${BASE_URL}/api/devices/${cfg1.deviceId}/diffs/${diffs[0].id}/revert`,
      { method: "POST", headers: { Cookie: cookieHeader } }
    );
    assert.equal(revertRes.status, 200);
    const revertJson = await revertRes.json();
    assert.equal(revertJson.ok, true);
    const revertedReadRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "read_file", arguments: { path: targetFile } },
      customDevicePass
    );
    const revertedContent = JSON.parse(revertedReadRes.body.result.content[0].text).content;
    assert.ok(revertedContent.includes("v = 1"));
    assert.ok(!revertedContent.includes("v = 2"));

    // Verify long-task guardrail: 3rd mutation without an active todo list must return TODO_LIST_REQUIRED
    const capFile = path.join(tempWs1, "cap.txt");
    const blockedMut = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "write_file", arguments: { path: capFile, content: "blocked?\n" } },
      customDevicePass
    );
    assert.equal(blockedMut.body.result.isError, true);
    assert.equal(JSON.parse(blockedMut.body.result.content[0].text).status, "TODO_LIST_REQUIRED");

    // Set active todo list via MCP & verify via REST endpoint
    const todoSetRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "manage_todo_list",
        arguments: {
          action: "set",
          title: "Update cap.txt versions",
          items: [
            { id: "1", title: "Write cap iterations", status: "in_progress" },
            { id: "2", title: "Verify retention cap", status: "pending" }
          ]
        }
      },
      customDevicePass
    );
    assert.equal(todoSetRes.body.result.isError, undefined);
    const todoRestRes = await fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/todos`, {
      headers: { Cookie: cookieHeader }
    });
    assert.equal(todoRestRes.status, 200);
    const todoRestJson = await todoRestRes.json();
    assert.equal(todoRestJson.todoList.items.length, 2);
    assert.equal(todoRestJson.todoList.title, "Update cap.txt versions");

    // Verify per-file 5-snapshot retention limit (6 edits to the same file -> 5 keep canRevert=true, oldest pruned)
    for (let i = 0; i < 6; i++) {
      const capWrite = await mcpCall(
        cfg1.mcpUrl,
        "tools/call",
        { name: "write_file", arguments: { path: capFile, content: `step ${i}\n` } },
        customDevicePass
      );
      assert.equal(capWrite.body.result.isError, undefined);
    }
    const capDiffsRes = await fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/diffs?limit=100`, {
      headers: { Cookie: cookieHeader }
    });
    const capDiffsJson = await capDiffsRes.json();
    const capDiffs = capDiffsJson.diffs.filter((d) => d.filePath === capFile);
    assert.equal(capDiffs.length, 6);
    assert.equal(capDiffs.filter((d) => d.canRevert).length, 5);
    assert.equal(capDiffs[capDiffs.length - 1].canRevert, false);

    // Update & get todo progress
    const todoUpdateRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "manage_todo_list",
        arguments: {
          action: "update",
          items: [
            { id: "1", status: "completed", note: "6 writes done" },
            { id: "2", status: "in_progress" }
          ]
        }
      },
      customDevicePass
    );
    assert.equal(JSON.parse(todoUpdateRes.body.result.content[0].text).completed_count, 1);

    const todoGetRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "manage_todo_list", arguments: { action: "get" } },
      customDevicePass
    );
    assert.equal(JSON.parse(todoGetRes.body.result.content[0].text).todo_list.items[0].status, "completed");

    // Clear todo list & verify empty
    const todoClearRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "manage_todo_list", arguments: { action: "clear" } },
      customDevicePass
    );
    assert.equal(JSON.parse(todoClearRes.body.result.content[0].text).todo_list.items.length, 0);

    console.log("7. Testing AUTO & BYPASS command execution on Device 1...");
    const toolsRes = await mcpCall(cfg1.mcpUrl, "tools/list", {}, customDevicePass);
    const runCmdTool = toolsRes.body.result.tools.find((t) => t.name === "run_command");
    assert.deepEqual(runCmdTool.inputSchema.required, ["command"]);

    // Issue #1: Validation failure logs to WebUI Activities without consuming todo-gate budget
    const badCwdCmd = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "run_command",
        arguments: {
          command: "echo nope",
          cwd: "/tmp/definitely-outside-workspace"
        }
      },
      customDevicePass
    );
    assert.equal(badCwdCmd.body.result.isError, true);
    const actRes = await fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/activities?limit=20`, {
      headers: { Cookie: cookieHeader }
    });
    const actJson = await actRes.json();
    assert.ok(actJson.activities.some((a) => a.title === "run_command validation failed" && a.status === "error"));

    const safeCmd = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "run_command",
        arguments: {
          command: "echo ok",
          cwd: tempWs1,
          risk_level: "safe",
          risk_reason: "Echo test"
        }
      },
      customDevicePass
    );
    assert.equal(JSON.parse(safeCmd.body.result.content[0].text).status, "auto_approved");

    const riskyCmd = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "run_command",
        arguments: {
          command: "mkdir sub && touch sub/a.txt",
          cwd: tempWs1,
          risk_level: "moderate",
          risk_reason: "Creates subdir"
        }
      },
      customDevicePass
    );
    const riskyPayload = JSON.parse(riskyCmd.body.result.content[0].text);
    assert.equal(riskyPayload.status, "APPROVAL_REQUIRED");

    const approvedCmd = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "run_command",
        arguments: {
          command: "mkdir sub && touch sub/a.txt",
          cwd: tempWs1,
          risk_level: "moderate",
          risk_reason: "Creates subdir",
          user_approved: true,
          approval_id: riskyPayload.approval_id
        }
      },
      customDevicePass
    );
    assert.equal(JSON.parse(approvedCmd.body.result.content[0].text).status, "user_approved");

    await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "manage_todo_list",
        arguments: {
          action: "set",
          title: "Minimal schema & Bypass tests",
          items: [{ id: "1", title: "Verify minimal run_command", status: "in_progress" }]
        }
      },
      customDevicePass
    );

    // Issue #1: Calling run_command with only { command } works in auto mode (defaults to moderate)
    const minimalAutoCmd = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "run_command",
        arguments: {
          command: "echo auto_minimal"
        }
      },
      customDevicePass
    );
    const minimalAutoPayload = JSON.parse(minimalAutoCmd.body.result.content[0].text);
    assert.equal(minimalAutoPayload.status, "APPROVAL_REQUIRED");
    assert.equal(minimalAutoPayload.effective_risk, "moderate");
    const rejectRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "reject_command",
        arguments: { approval_id: minimalAutoPayload.approval_id, reason: "cleanup" }
      },
      customDevicePass
    );
    assert.equal(rejectRes.body.result.isError, undefined);
    const rejectPayload = JSON.parse(rejectRes.body.result.content[0].text);
    assert.equal(rejectPayload.status, "REJECTED");
    const cmdsAfterReject = await fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/commands?limit=20`, {
      headers: { Cookie: cookieHeader }
    });
    const cmdsJson = await cmdsAfterReject.json();
    const rejectedRow = cmdsJson.commands.find((c) => c.id === minimalAutoPayload.approval_id);
    assert.equal(rejectedRow?.status, "rejected");

    await fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({ executionMode: "bypass" })
    });

    const bypassCmd = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "run_command",
        arguments: {
          command: "mkdir sub2",
          cwd: tempWs1,
          risk_level: "moderate",
          risk_reason: "Create dir"
        }
      },
      customDevicePass
    );
    assert.equal(JSON.parse(bypassCmd.body.result.content[0].text).status, "bypassed");

    // Issue #1: Minimal { command } works directly in bypass mode
    const minimalBypassCmd = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "run_command",
        arguments: {
          command: "echo minimal_bypass_ok"
        }
      },
      customDevicePass
    );
    const minimalBypassPayload = JSON.parse(minimalBypassCmd.body.result.content[0].text);
    assert.equal(minimalBypassPayload.status, "bypassed");
    assert.ok(minimalBypassPayload.stdout.includes("minimal_bypass_ok"));

    const delTodoRes = await fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/todos`, {
      method: "DELETE",
      headers: { Cookie: cookieHeader }
    });
    assert.equal(delTodoRes.status, 200);
    assert.equal((await delTodoRes.json()).todoList.items.length, 0);

    console.log("8. Testing read-only local Agent Skills discovery & on-demand loading...");
    const tempSkillsDir = path.join(tempRoot, "skills");
    const demoSkillDir = path.join(tempSkillsDir, "demo-deploy");
    fs.mkdirSync(path.join(demoSkillDir, "references"), { recursive: true });
    fs.writeFileSync(
      path.join(demoSkillDir, "SKILL.md"),
      `---\nname: demo-deploy\ndescription: >-\n  Multi-line skill description for deployment workflow tests.\n---\n\n# Demo Deploy Skill\nAlways run preflight checks before deploying.\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(demoSkillDir, "references", "checklist.md"),
      "# Preflight Checklist\n- Verify tests pass\n",
      "utf8"
    );

    // Disabled by default
    const disabledSkillsRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "list_skills", arguments: {} },
      customDevicePass
    );
    const disabledSkillsPayload = JSON.parse(disabledSkillsRes.body.result.content[0].text);
    assert.equal(disabledSkillsPayload.enabled, false);
    assert.equal(disabledSkillsPayload.count, 0);

    // Enable & scan on Device 1 (Go client) and Device 2 (Node client)
    const patchSkills1 = await fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/skills`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({ enabled: true, autoDiscover: false, customPaths: [tempSkillsDir] })
    });
    assert.equal(patchSkills1.status, 200);
    const skillsState1 = await patchSkills1.json();
    assert.equal(skillsState1.config.enabled, true);
    assert.equal(skillsState1.index.skills.length, 1);
    assert.equal(skillsState1.index.skills[0].name, "demo-deploy");

    const patchSkills2 = await fetch(`${BASE_URL}/api/devices/${cfg2.deviceId}/skills`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({ enabled: true, autoDiscover: false, customPaths: [tempSkillsDir] })
    });
    assert.equal(patchSkills2.status, 200);
    const skillsState2 = await patchSkills2.json();
    assert.equal(skillsState2.index.skills.length, 1);
    assert.equal(skillsState2.index.skills[0].name, "demo-deploy");

    // Verify progressive disclosure in initialize.instructions & resource
    const initSkillsRes = await mcpCall(
      cfg1.mcpUrl,
      "initialize",
      { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
      customDevicePass
    );
    assert.ok(initSkillsRes.body.result.instructions.includes("demo-deploy"));
    assert.ok(
      initSkillsRes.body.result.instructions.includes(
        "Multi-line skill description for deployment workflow tests."
      )
    );

    const skillResourceRes = await mcpCall(
      cfg1.mcpUrl,
      "resources/read",
      { uri: "gemini-mcp://skills" },
      customDevicePass
    );
    const skillResourceJson = JSON.parse(skillResourceRes.body.result.contents[0].text);
    assert.equal(skillResourceJson.skills[0].name, "demo-deploy");

    // Read SKILL.md and reference file via Node client (Device 2) and Go client (Device 1)
    const readSkill1 = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "read_skill", arguments: { name: "demo-deploy" } },
      customDevicePass
    );
    const readSkill1Json = JSON.parse(readSkill1.body.result.content[0].text);
    assert.ok(readSkill1Json.content.includes("Always run preflight checks"));

    const readSkillRef2 = await mcpCall(
      cfg2.mcpUrl,
      "tools/call",
      { name: "read_skill", arguments: { name: "demo-deploy", file: "references/checklist.md" } },
      cfg2.gatewayToken
    );
    const readSkillRef2Json = JSON.parse(readSkillRef2.body.result.content[0].text);
    assert.ok(readSkillRef2Json.content.includes("Preflight Checklist"));

    // Security: path traversal inside read_skill must be blocked, and write_file into skills dir must be blocked
    const traversalRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      { name: "read_skill", arguments: { name: "demo-deploy", file: "../../etc/passwd" } },
      customDevicePass
    );
    assert.equal(traversalRes.body.result.isError, true);

    const writeSkillRes = await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "write_file",
        arguments: { path: path.join(demoSkillDir, "pwned.md"), content: "should fail" }
      },
      customDevicePass
    );
    assert.equal(writeSkillRes.body.result.isError, true);

    console.log("9. Testing command timeout process-tree cleanup & output preservation (Go + Node)...");
    const addWs2Res = await fetch(`${BASE_URL}/api/devices/${cfg2.deviceId}/workspaces`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({ name: "e2e-ws2", path: tempWs2, description: "Device 2 WS" })
    });
    assert.equal(addWs2Res.status, 201);

    await Promise.all([
      fetch(`${BASE_URL}/api/devices/${cfg1.deviceId}/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: JSON.stringify({ executionMode: "bypass", commandTimeoutMs: 5000 })
      }),
      fetch(`${BASE_URL}/api/devices/${cfg2.deviceId}/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: JSON.stringify({ executionMode: "bypass", commandTimeoutMs: 5000 })
      })
    ]);

    const timeoutCmdText = "echo before_timeout_e2e && sleep 30 & wait";
    const [timeoutRes1, timeoutRes2] = await Promise.all([
      mcpCall(
        cfg1.mcpUrl,
        "tools/call",
        { name: "run_command", arguments: { command: timeoutCmdText, cwd: tempWs1 } },
        customDevicePass
      ),
      mcpCall(
        cfg2.mcpUrl,
        "tools/call",
        { name: "run_command", arguments: { command: timeoutCmdText, cwd: tempWs2 } },
        cfg2.gatewayToken
      )
    ]);

    for (const [label, res] of [
      ["Go client", timeoutRes1],
      ["Node client", timeoutRes2]
    ]) {
      const payload = JSON.parse(res.body.result.content[0].text);
      assert.equal(payload.exit_code, 124, `${label} expected exit_code 124, got ${JSON.stringify(payload)}`);
      assert.ok(
        payload.stdout.includes("before_timeout_e2e"),
        `${label} expected stdout to include pre-timeout output, got ${JSON.stringify(payload)}`
      );
      assert.ok(
        payload.stderr.includes("[Timed out"),
        `${label} expected stderr to include timeout marker, got ${JSON.stringify(payload)}`
      );
    }

    console.log("10. Testing background command management (start/poll/kill on Go + Node)...");
    await mcpCall(
      cfg1.mcpUrl,
      "tools/call",
      {
        name: "manage_todo_list",
        arguments: {
          action: "set",
          title: "Background command E2E test",
          items: [{ id: "1", title: "Start/poll/kill background job", status: "in_progress" }]
        }
      },
      customDevicePass
    );
    for (const [label, mcpUrl, token, cwdPath] of [
      ["Go client", cfg1.mcpUrl, customDevicePass, tempWs1],
      ["Node client", cfg2.mcpUrl, cfg2.gatewayToken, tempWs2]
    ]) {
      const startRes = await mcpCall(
        mcpUrl,
        "tools/call",
        {
          name: "start_background_command",
          arguments: { command: "echo bg_started_ok && sleep 30", cwd: cwdPath }
        },
        token
      );
      assert.equal(
        startRes.body.result.isError,
        undefined,
        `${label} start failed: ${JSON.stringify(startRes.body.result)}`
      );
      const started = JSON.parse(startRes.body.result.content[0].text);
      assert.ok(started.job_id, `${label} missing job_id`);

      const pollRes = await mcpCall(
        mcpUrl,
        "tools/call",
        {
          name: "get_command_output",
          arguments: { job_id: started.job_id, wait_ms: 400 }
        },
        token
      );
      const polled = JSON.parse(pollRes.body.result.content[0].text);
      assert.equal(polled.status, "running", `${label} expected running`);
      assert.ok(polled.stdout.includes("bg_started_ok"), `${label} missing bg_started_ok`);

      const killRes = await mcpCall(
        mcpUrl,
        "tools/call",
        {
          name: "kill_command",
          arguments: { job_id: started.job_id }
        },
        token
      );
      const killed = JSON.parse(killRes.body.result.content[0].text);
      assert.equal(killed.status, "killed", `${label} expected killed`);
    }

    console.log("ALL MULTI-DEVICE E2E CHECKS PASSED!");
  } finally {
    killProcessTree(clientProc1);
    killProcessTree(clientProc2);
    killProcessTree(workerProc);
    await sleep(300);
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.rmSync(wranglerPersist, { recursive: true, force: true });
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("E2E TEST FAILED:", err);
    process.exit(1);
  });
