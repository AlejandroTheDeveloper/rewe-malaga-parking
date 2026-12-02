import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ReaderMode } from "./types.js";

export interface AppConfig {
  port: number;
  readerMode: ReaderMode;
  allowLiveWrites: boolean;
  parkingSiteId: string;
  sitesConfigPath?: string;
  portalUrl?: string;
  portalUsername: string;
  portalPassword: string;
  chromePath?: string;
  cacheTtlMs: number;
  geminiApiKey?: string;
  geminiModel: string;
  publicBaseUrl?: string;
  readerApiKey?: string;
  headless: boolean;
  simulatorPort: number;
}

/**
 * Zero-dependency .env loader that populates process.env without
 * overriding variables already set in the environment.
 */
export function loadDotEnv(customPath?: string): void {
  const candidates = [
    customPath,
    path.resolve(process.cwd(), ".env"),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.env"),
  ].filter((p): p is string => Boolean(p));

  const target = candidates.find((p) => fs.existsSync(p));
  if (!target) return;

  const lines = fs.readFileSync(target, "utf-8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!key || process.env[key] !== undefined) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

function cleanSecretValue(val?: string): string | undefined {
  const s = val?.trim();
  if (!s || s.startsWith("REPLACE_WITH_")) return undefined;
  return s;
}

export function resolveReaderMode(env: NodeJS.ProcessEnv = process.env): ReaderMode {
  const raw = env.READER_MODE?.trim().toLowerCase();
  if (raw === "simulator" || raw === "live" || raw === "mock") {
    return raw;
  }
  if (cleanSecretValue(env.PORTAL_URL)) {
    return "live";
  }
  return "mock";
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const port = Number.parseInt(env.PORT ?? "4001", 10);
  const cacheTtlMs = Number.parseInt(env.CACHE_TTL_MS ?? "15000", 10);
  const simulatorPort = Number.parseInt(env.SIMULATOR_PORT ?? "0", 10);

  return {
    port: Number.isFinite(port) && port > 0 ? port : 4001,
    readerMode: resolveReaderMode(env),
    allowLiveWrites: env.ALLOW_LIVE_WRITES?.trim().toLowerCase() === "true",
    parkingSiteId: env.PARKING_SITE_ID?.trim() || "malaga-equinsa",
    sitesConfigPath: env.SITES_CONFIG_PATH?.trim() || undefined,
    portalUrl: cleanSecretValue(env.PORTAL_URL),
    portalUsername: cleanSecretValue(env.PORTAL_USERNAME) || "Youssef.Ayad@rewe-group.com",
    portalPassword: cleanSecretValue(env.PORTAL_PASSWORD) ?? "rewe-parking-demo",
    chromePath: env.CHROME_PATH?.trim() || undefined,
    cacheTtlMs: Number.isFinite(cacheTtlMs) && cacheTtlMs >= 0 ? cacheTtlMs : 15000,
    geminiApiKey: cleanSecretValue(env.GEMINI_API_KEY),
    geminiModel: env.GEMINI_MODEL?.trim() || "gemini-2.5-flash",
    publicBaseUrl: env.PUBLIC_BASE_URL?.trim() || undefined,
    readerApiKey: env.READER_API_KEY?.trim() || undefined,
    headless: env.HEADLESS?.trim().toLowerCase() !== "false",
    simulatorPort: Number.isFinite(simulatorPort) && simulatorPort >= 0 ? simulatorPort : 0,
  };
}
