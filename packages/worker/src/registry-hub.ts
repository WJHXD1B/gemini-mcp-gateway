import { DurableObject } from "cloudflare:workers";
import type { DeviceSummary, GlobalSettings } from "@gemini-mcp/shared";
import { generateToken, hashPassword, maskToken, verifyPassword } from "./auth.js";
import type { Env } from "./env.js";

interface GlobalSettingRow extends Record<string, SqlStorageValue> {
  key: string;
  value: string;
}

interface DeviceRow extends Record<string, SqlStorageValue> {
  device_id: string;
  name: string;
  hostname: string;
  platform: string;
  arch: string;
  node_version: string;
  client_version: string | null;
  online: number;
  connected_at: number | null;
  last_seen_at: number | null;
  created_at: number;
}

function mapDeviceRow(row: DeviceRow): DeviceSummary {
  return {
    deviceId: row.device_id,
    name: row.name,
    hostname: row.hostname,
    platform: row.platform,
    arch: row.arch,
    nodeVersion: row.node_version,
    ...(row.client_version ? { clientVersion: row.client_version } : {}),
    online: row.online === 1,
    connectedAt: row.connected_at,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at
  };
}

export class RegistryHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS global_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS devices (
          device_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          hostname TEXT NOT NULL DEFAULT '',
          platform TEXT NOT NULL DEFAULT '',
          arch TEXT NOT NULL DEFAULT '',
          node_version TEXT NOT NULL DEFAULT '',
          online INTEGER NOT NULL DEFAULT 0,
          connected_at INTEGER,
          last_seen_at INTEGER,
          created_at INTEGER NOT NULL,
          client_version TEXT
        );
      `);

      try {
        this.ctx.storage.sql.exec("ALTER TABLE devices ADD COLUMN client_version TEXT");
      } catch {
        // column already exists on migrated Durable Objects
      }

      if (!this.getSetting("clientToken")) {
        const initialClientToken = this.env.CLIENT_TOKEN?.trim() || generateToken("gcli_");
        this.setSetting("clientToken", initialClientToken);
      }

      if (!this.getSetting("passwordVersion")) {
        this.setSetting("passwordVersion", "1");
      }

      if (!this.getSetting("adminPasswordHash") && this.env.ADMIN_PASSWORD?.trim()) {
        const hashed = await hashPassword(this.env.ADMIN_PASSWORD.trim());
        this.setSetting("adminPasswordHash", hashed);
      }
    });
  }

  private getSetting(key: string): string | null {
    const rows = this.ctx.storage.sql
      .exec<GlobalSettingRow>("SELECT key, value FROM global_settings WHERE key = ?", key)
      .toArray();
    return rows[0]?.value ?? null;
  }

  private setSetting(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO global_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value
    );
  }

  async isPasswordConfigured(): Promise<boolean> {
    if (this.getSetting("adminPasswordHash")) {
      return true;
    }
    return Boolean(this.env.ADMIN_PASSWORD?.trim());
  }

  async getPasswordVersion(): Promise<number> {
    return Number(this.getSetting("passwordVersion") ?? "1") || 1;
  }

  async verifyAdminPassword(
    password: string
  ): Promise<{ ok: boolean; configured: boolean; passwordVersion: number }> {
    let hash = this.getSetting("adminPasswordHash");
    if (!hash && this.env.ADMIN_PASSWORD?.trim()) {
      hash = await hashPassword(this.env.ADMIN_PASSWORD.trim());
      this.setSetting("adminPasswordHash", hash);
    }
    const pwVer = await this.getPasswordVersion();
    if (!hash) {
      return { ok: false, configured: false, passwordVersion: pwVer };
    }
    const ok = await verifyPassword(password, hash);
    return { ok, configured: true, passwordVersion: pwVer };
  }

  async changeAdminPassword(
    currentPassword: string,
    newPassword: string
  ): Promise<{ ok: boolean; error?: string; passwordVersion?: number }> {
    if (newPassword.trim().length < 6) {
      return { ok: false, error: "New password must be at least 6 characters" };
    }
    const check = await this.verifyAdminPassword(currentPassword);
    if (!check.configured) {
      return { ok: false, error: "Admin password is not configured" };
    }
    if (!check.ok) {
      return { ok: false, error: "Current password is incorrect" };
    }
    const nextHash = await hashPassword(newPassword);
    const nextVer = (await this.getPasswordVersion()) + 1;
    this.setSetting("adminPasswordHash", nextHash);
    this.setSetting("passwordVersion", String(nextVer));
    this.setSetting("passwordUpdatedAt", String(Date.now()));
    return { ok: true, passwordVersion: nextVer };
  }

  async getClientToken(): Promise<string> {
    let token = this.getSetting("clientToken");
    if (!token) {
      token = this.env.CLIENT_TOKEN?.trim() || generateToken("gcli_");
      this.setSetting("clientToken", token);
    }
    return token;
  }

  async rotateClientToken(): Promise<GlobalSettings> {
    const next = generateToken("gcli_");
    this.setSetting("clientToken", next);
    return this.getGlobalSettings(true);
  }

  async getGlobalSettings(includeSecret = false): Promise<GlobalSettings> {
    const clientToken = await this.getClientToken();
    const updatedRaw = this.getSetting("passwordUpdatedAt");
    const deviceCount = this.ctx.storage.sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM devices")
      .one().c;

    return {
      clientTokenPreview: maskToken(clientToken),
      ...(includeSecret ? { clientTokenFull: clientToken } : {}),
      passwordUpdatedAt: updatedRaw ? Number(updatedRaw) : null,
      deviceCount
    };
  }

  async upsertDevice(input: {
    deviceId: string;
    name: string;
    hostname: string;
    platform: string;
    arch: string;
    nodeVersion: string;
    clientVersion?: string;
    online: boolean;
    connectedAt: number | null;
    lastSeenAt: number | null;
  }): Promise<DeviceSummary> {
    const now = Date.now();
    const clientVersion =
      typeof input.clientVersion === "string" && input.clientVersion.trim()
        ? input.clientVersion.trim()
        : null;
    this.ctx.storage.sql.exec(
      `INSERT INTO devices (
        device_id, name, hostname, platform, arch, node_version, client_version,
        online, connected_at, last_seen_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        name = excluded.name,
        hostname = excluded.hostname,
        platform = excluded.platform,
        arch = excluded.arch,
        node_version = excluded.node_version,
        client_version = COALESCE(excluded.client_version, devices.client_version),
        online = excluded.online,
        connected_at = COALESCE(excluded.connected_at, devices.connected_at),
        last_seen_at = COALESCE(excluded.last_seen_at, devices.last_seen_at)`,
      input.deviceId,
      input.name,
      input.hostname,
      input.platform,
      input.arch,
      input.nodeVersion,
      clientVersion,
      input.online ? 1 : 0,
      input.connectedAt,
      input.lastSeenAt,
      now
    );

    const row = this.ctx.storage.sql
      .exec<DeviceRow>("SELECT * FROM devices WHERE device_id = ?", input.deviceId)
      .one();
    return mapDeviceRow(row);
  }

  async markDeviceOffline(deviceId: string): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE devices SET online = 0, last_seen_at = ? WHERE device_id = ?",
      Date.now(),
      deviceId
    );
  }

  async listDevices(): Promise<DeviceSummary[]> {
    const rows = this.ctx.storage.sql
      .exec<DeviceRow>(
        "SELECT * FROM devices ORDER BY online DESC, last_seen_at DESC, created_at DESC"
      )
      .toArray();
    return rows.map(mapDeviceRow);
  }

  async deleteDevice(deviceId: string): Promise<boolean> {
    const existing = this.ctx.storage.sql
      .exec<DeviceRow>("SELECT * FROM devices WHERE device_id = ?", deviceId)
      .toArray()[0];
    if (!existing) {
      return false;
    }
    this.ctx.storage.sql.exec("DELETE FROM devices WHERE device_id = ?", deviceId);
    return true;
  }
}
