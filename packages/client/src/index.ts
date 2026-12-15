#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import {
  generateDeviceId,
  getDefaultConfigPath,
  loadConfigFile,
  saveConfigFile,
  type ClientConfig
} from "./config.js";
import { RelayWsClient } from "./ws-client.js";

function parseArgs(argv: string[]): {
  command: string | null;
  flags: Record<string, string | boolean>;
} {
  let command: string | null = null;
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      flags.help = true;
    } else if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else if (!command) {
      command = arg;
    }
  }
  return { command, flags };
}

function printHelp(): void {
  console.log(`gemini-mcp - Local machine relay agent for Gemini Remote MCP

Usage:
  gemini-mcp [init] [options]

Commands:
  (default)   Connect to the Gateway server (prompts interactively on first run if unconfigured)
  init        Write/update the local config file and exit without connecting

Options:
  --config <path>     Path to config JSON (default: ~/.gemini-mcp/config.json)
  --url <url>         Server URL (or env GEMINI_MCP_URL)
  --token <token>     Client registration token (or env GEMINI_MCP_CLIENT_TOKEN)
  --device-id <id>    Explicit unique device ID (auto-generated & saved if omitted)
  --name <label>      Display name for this device (defaults to hostname)
  --skills            Enable read-only local Agent Skills discovery (~/.agents/skills, etc.)
  --skills-dir <dirs> Comma-separated custom Agent Skills root directories (implies --skills)
  --save              Persist CLI --url / --token / --name / --skills overrides into config file
  --help              Show this help message
`);
}

function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, "");
}

async function promptLine(
  rl: readline.Interface,
  label: string,
  required: boolean,
  defaultVal = ""
): Promise<string> {
  while (true) {
    process.stdout.write(`\n${label}\n`);
    try {
      const answer = (await rl.question("> ")).replace(/\r/g, "").trim();
      if (!answer && defaultVal) {
        return defaultVal;
      }
      if (answer || !required) {
        return answer;
      }
      console.log("  Value cannot be empty. Please try again (Ctrl+C to cancel).");
    } catch {
      console.error("\nSetup cancelled.");
      process.exit(1);
    }
  }
}

async function promptMissingConfig(
  currentUrl: string,
  currentToken: string,
  currentName: string
): Promise<{ url: string; token: string; name: string }> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });
  try {
    console.log("\nFirst-time setup for Gemini MCP Client");
    const url =
      currentUrl ||
      (await promptLine(rl, "[1/3] Server URL (e.g. https://your-gateway.example.com)", true));
    const token =
      currentToken ||
      (await promptLine(rl, "[2/3] Client Token (from WebUI Settings)", true));
    const name = await promptLine(
      rl,
      `[3/3] Device Name [default: ${currentName}]`,
      false,
      currentName
    );
    console.log("");
    return {
      url,
      token,
      name: name || currentName
    };
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (flags.help) {
    printHelp();
    process.exit(0);
  }

  const configPath = path.resolve(
    (typeof flags.config === "string" ? flags.config : undefined) ??
      process.env.GEMINI_MCP_CONFIG ??
      getDefaultConfigPath()
  );

  const fileExists = fs.existsSync(configPath);
  const fileConfig = loadConfigFile(configPath);

  let url =
    (typeof flags.url === "string" ? flags.url : undefined) ??
    process.env.GEMINI_MCP_URL ??
    fileConfig.serverUrl ??
    "";
  let token =
    (typeof flags.token === "string" ? flags.token : undefined) ??
    process.env.GEMINI_MCP_CLIENT_TOKEN ??
    fileConfig.clientToken ??
    "";
  const deviceId =
    (typeof flags["device-id"] === "string" ? flags["device-id"] : undefined) ??
    process.env.GEMINI_MCP_DEVICE_ID ??
    fileConfig.deviceId ??
    generateDeviceId();
  let name =
    (typeof flags.name === "string" ? flags.name : undefined) ??
    process.env.GEMINI_MCP_CLIENT_NAME ??
    fileConfig.deviceName ??
    os.hostname();

  let prompted = false;
  if ((!url || !token) && process.stdin.isTTY && process.stdout.isTTY) {
    const answers = await promptMissingConfig(url, token, name);
    url = answers.url;
    token = answers.token;
    name = answers.name;
    prompted = true;
  }

  url = normalizeServerUrl(url);

  const shouldSave = command === "init" || flags.save === true || !fileExists || prompted;

  const rawSkillsDir = typeof flags["skills-dir"] === "string" ? flags["skills-dir"].trim() : "";
  const skillsDirs = rawSkillsDir
    ? rawSkillsDir
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : fileConfig.skillsDirs;

  const hasSkillsHint =
    flags.skills === true ||
    Boolean(rawSkillsDir) ||
    fileConfig.enableSkills !== undefined ||
    fileConfig.autoDiscoverSkills !== undefined;

  const skillsConfigHint = hasSkillsHint
    ? {
        enabled: flags.skills === true || Boolean(rawSkillsDir) || fileConfig.enableSkills === true,
        autoDiscover: fileConfig.autoDiscoverSkills ?? true,
        ...(skillsDirs && skillsDirs.length > 0 ? { customPaths: skillsDirs } : {})
      }
    : undefined;

  if (!url || !token) {
    console.error(
      `Error: Missing serverUrl or clientToken.\nPass --url and --token, or configure them in ${configPath}.\n`
    );
    printHelp();
    process.exit(1);
  }

  if (shouldSave) {
    const nextConfig: ClientConfig = {
      ...fileConfig,
      serverUrl: url,
      clientToken: token,
      deviceId,
      deviceName: name,
      ...(skillsConfigHint
        ? {
            enableSkills: skillsConfigHint.enabled,
            autoDiscoverSkills: skillsConfigHint.autoDiscover,
            skillsDirs: skillsConfigHint.customPaths ?? fileConfig.skillsDirs
          }
        : {}),
      updatedAt: new Date().toISOString()
    };
    saveConfigFile(configPath, nextConfig);
    console.log(`[gemini-mcp-client] Saved configuration to ${configPath}`);
  }

  if (command === "init") {
    console.log(`[gemini-mcp-client] Initialized deviceId=${deviceId}. Run without 'init' to connect.`);
    process.exit(0);
  }

  const client = new RelayWsClient({
    url,
    token,
    deviceId,
    name,
    configPath,
    saveConnectionFields: shouldSave,
    ...(skillsConfigHint ? { skillsConfig: skillsConfigHint } : {})
  });
  client.start();

  const shutdown = (): void => {
    console.log("\n[gemini-mcp-client] Shutting down...");
    client.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[gemini-mcp-client] Fatal error:", err);
  process.exit(1);
});
