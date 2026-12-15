import type { RegistryHub } from "./registry-hub.js";
import type { RelayHub } from "./relay-hub.js";

export interface Env {
  ASSETS: Fetcher;
  RELAY_HUB: DurableObjectNamespace<RelayHub>;
  REGISTRY_HUB: DurableObjectNamespace<RegistryHub>;
  ADMIN_PASSWORD?: string;
  GATEWAY_TOKEN?: string;
  CLIENT_TOKEN?: string;
  SESSION_SECRET?: string;
  OAUTH_ALLOWED_REDIRECT_HOSTS?: string;
}
