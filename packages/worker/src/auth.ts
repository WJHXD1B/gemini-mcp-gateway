const encoder = new TextEncoder();

export const SESSION_COOKIE_NAME = "gmcp_session";

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function fromHex(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    const byte = Number.parseInt(hex.slice(i, i + 2), 16);
    if (Number.isNaN(byte)) return null;
    out[i / 2] = byte;
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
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

export async function constantTimeEquals(a: string, b: string): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b))
  ]);
  const viewA = new Uint8Array(digestA);
  const viewB = new Uint8Array(digestB);
  let diff = 0;
  for (let i = 0; i < viewA.length; i++) {
    diff |= viewA[i]! ^ viewB[i]!;
  }
  return diff === 0;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return `pbkdf2$${toHex(salt.buffer)}$${toHex(bits)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "pbkdf2") {
    return false;
  }
  const salt = fromHex(parts[1]!);
  const expectedHex = parts[2]!;
  if (!salt || !expectedHex) {
    return false;
  }
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: 100_000, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return constantTimeEquals(toHex(bits), expectedHex);
}

export function generateToken(prefix: string, byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return `${prefix}${toHex(bytes.buffer)}`;
}

export function maskToken(token: string): string {
  if (token.length <= 10) {
    return "••••••••";
  }
  return `${token.slice(0, 8)}••••••••${token.slice(-4)}`;
}

async function getHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

export function resolveSessionSecret(sessionSecret?: string, adminPassword?: string): string {
  if (sessionSecret && sessionSecret.trim().length > 0) {
    return sessionSecret.trim();
  }
  if (adminPassword && adminPassword.trim().length > 0) {
    return `derived::${adminPassword.trim()}::gemini-mcp`;
  }
  return "ephemeral-fallback-secret-set-ADMIN_PASSWORD";
}

export async function signSessionCookie(
  secret: string,
  passwordVersion = 1,
  ttlSeconds = 60 * 60 * 24 * 7
): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const nonce = generateToken("", 8);
  const payload = JSON.stringify({ sub: "admin", exp, pwVer: passwordVersion, nonce });
  const payloadB64 = toBase64Url(encoder.encode(payload));
  const key = await getHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64));
  const sigB64 = toBase64Url(new Uint8Array(sig));
  return `${payloadB64}.${sigB64}`;
}

export async function verifySessionCookie(
  token: string | undefined,
  secret: string,
  expectedPasswordVersion?: number
): Promise<boolean> {
  if (!token) {
    return false;
  }
  const parts = token.split(".");
  if (parts.length !== 2) {
    return false;
  }
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) {
    return false;
  }
  const sigBytes = fromBase64Url(sigB64);
  const payloadBytes = fromBase64Url(payloadB64);
  if (!sigBytes || !payloadBytes) {
    return false;
  }
  const key = await getHmacKey(secret);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes as BufferSource,
    encoder.encode(payloadB64)
  );
  if (!valid) {
    return false;
  }
  try {
    const decoded = JSON.parse(new TextDecoder().decode(payloadBytes)) as {
      exp?: unknown;
      sub?: unknown;
      pwVer?: unknown;
    };
    if (decoded.sub !== "admin" || typeof decoded.exp !== "number") {
      return false;
    }
    if (decoded.exp <= Math.floor(Date.now() / 1000)) {
      return false;
    }
    if (
      expectedPasswordVersion !== undefined &&
      decoded.pwVer !== expectedPasswordVersion
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) {
    return out;
  }
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) {
      out[name] = decodeURIComponent(val);
    }
  }
  return out;
}

export function buildSessionSetCookieHeader(
  value: string,
  requestUrl: string,
  maxAgeSeconds = 60 * 60 * 24 * 7
): string {
  const isHttps = new URL(requestUrl).protocol === "https:";
  const securePart = isHttps ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${securePart}`;
}

export function buildLogoutCookieHeader(requestUrl: string): string {
  const isHttps = new URL(requestUrl).protocol === "https:";
  const securePart = isHttps ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${securePart}`;
}
