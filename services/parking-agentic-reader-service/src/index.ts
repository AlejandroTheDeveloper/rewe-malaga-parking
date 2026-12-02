import type http from "node:http";
import { AgenticExtractor } from "./agent/agenticExtractor.js";
import { BrowserManager } from "./agent/browserManager.js";
import { EquinsaReader } from "./agent/equinsaReader.js";
import { createApp } from "./app.js";
import { loadConfig, loadDotEnv, type AppConfig } from "./config.js";
import { BrowserParkingProvider } from "./providers/browserProvider.js";
import { MockParkingProvider } from "./providers/mockProvider.js";
import type { ParkingReaderProvider } from "./providers/types.js";
import { MockEquinsaPortal } from "./simulator/mockEquinsaPortal.js";
import { SiteRegistry } from "./sites/registry.js";

export interface RunningService {
  port: number;
  baseUrl: string;
  config: AppConfig;
  siteRegistry: SiteRegistry;
  provider: ParkingReaderProvider;
  simulator?: MockEquinsaPortal;
  server: http.Server;
  stop: () => Promise<void>;
}

export async function startService(
  overrides?: Partial<AppConfig>
): Promise<RunningService> {
  const config: AppConfig = {
    ...loadConfig(),
    ...overrides,
  };

  let simulator: MockEquinsaPortal | undefined;
  let effectivePortalUrl = config.portalUrl;

  if (config.readerMode === "simulator") {
    simulator = new MockEquinsaPortal({
      expectedUsername: config.portalUsername,
      expectedPassword: config.portalPassword,
    });
    effectivePortalUrl = await simulator.start(config.simulatorPort);
  }

  const siteRegistry = new SiteRegistry({
    defaultSiteId: config.parkingSiteId,
    sitesConfigPath: config.sitesConfigPath,
    portalUrlOverride: effectivePortalUrl,
  });

  const baseUrl = config.publicBaseUrl || `http://localhost:${config.port}`;

  let provider: ParkingReaderProvider;
  if (config.readerMode === "mock") {
    provider = new MockParkingProvider({
      cacheTtlMs: config.cacheTtlMs,
      baseUrl,
      portalAccount: config.portalUsername,
    });
  } else {
    const extractor = new AgenticExtractor({
      geminiApiKey: config.geminiApiKey,
      geminiModel: config.geminiModel,
    });
    const browserManager = new BrowserManager({
      username: config.portalUsername,
      password: config.portalPassword,
      chromePath: config.chromePath,
      headless: config.headless,
      extractor,
    });
    const reader = new EquinsaReader(extractor);
    provider = new BrowserParkingProvider({
      mode: config.readerMode,
      browserManager,
      reader,
      cacheTtlMs: config.cacheTtlMs,
      defaultPortalUrl: effectivePortalUrl,
      baseUrl,
      portalAccount: config.portalUsername,
      allowLiveWrites: config.allowLiveWrites,
    });
  }

  const app = createApp({ provider, siteRegistry, apiKey: config.readerApiKey });

  const server = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(config.port, "0.0.0.0", () => resolve(srv));
  });

  const address = server.address();
  const actualPort =
    address && typeof address === "object" ? address.port : config.port;

  const stop = async (): Promise<void> => {
    await provider.close();
    if (simulator) {
      await simulator.stop();
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  };

  return {
    port: actualPort,
    baseUrl: `http://127.0.0.1:${actualPort}`,
    config,
    siteRegistry,
    provider,
    simulator,
    server,
    stop,
  };
}

const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith("/index.ts") ||
    process.argv[1].endsWith("\\index.ts") ||
    process.argv[1].endsWith("/index.js") ||
    process.argv[1].endsWith("\\index.js"));

if (isMain) {
  loadDotEnv();
  startService()
    .then((running) => {
      console.log(
        `[parking-agentic-reader-service] listening on port ${running.port} (mode=${running.config.readerMode}, site=${running.siteRegistry.getDefaultSiteId()}, allowLiveWrites=${running.config.allowLiveWrites})`
      );
      if (running.simulator) {
        console.log(
          `[parking-agentic-reader-service] simulator portal running at ${running.simulator.getUrl()}`
        );
      }

      const shutdown = async () => {
        await running.stop();
        process.exit(0);
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error("[parking-agentic-reader-service] failed to start:", err);
      process.exit(1);
    });
}
