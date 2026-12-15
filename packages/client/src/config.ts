import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ClientConfig {
  serverUrl: string;
  clientToken: string;
  deviceId: string;
  deviceName: string;
  mcpUrl?: string;
  gatewayToken?: string;
  gatewayHeaderName?: string;
  enableSkills?: boolean;
  autoDiscoverSkills?: boolean;
  skillsDirs?: string[];
  updatedAt?: string;
}

export function getDefaultConfigPath(): string {
  return path.join(os.homedir(), ".gemini-mcp", "config.json");
}

export function loadConfigFile(configPath: string): Partial<ClientConfig> {
  if (!fs.existsSync(configPath)) {
    return {};
  }
  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") {
      return parsed as Partial<ClientConfig>;
    }
    return {};
  } catch (err) {
    console.warn(
      `[gemini-mcp-client] Warning: failed to parse config file at ${configPath}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return {};
  }
}

export function saveConfigFile(configPath: string, config: ClientConfig): void {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600
  });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    // ignore on platforms that do not support chmod
  }
}

export function generateDeviceId(): string {
  return `dev_${crypto.randomBytes(6).toString("hex")}`;
}
