import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { Page } from "playwright-core";
import { AgenticExtractor } from "../src/agent/agenticExtractor.js";
import type {
  AuthenticatedSessionContext,
  BrowserManager,
} from "../src/agent/browserManager.js";
import { EquinsaReader, type PortalScrapeResult } from "../src/agent/equinsaReader.js";
import { buildSlotsAndStatus } from "../src/agent/slotBuilder.js";
import { loadDotEnv } from "../src/config.js";
import { BrowserParkingProvider } from "../src/providers/browserProvider.js";
import { MALAGA_EQUINSA_SITE } from "../src/sites/malagaEquinsa.js";
import { ApiError } from "../src/types.js";

describe("Live mode safe local-overlay & loadDotEnv", () => {
  it("loadDotEnv populates missing env vars without overriding existing env vars", () => {
    const tmpEnv = path.join(
      os.tmpdir(),
      `test-dotenv-${Date.now()}-${Math.random().toString(36).slice(2)}.env`
    );
    fs.writeFileSync(
      tmpEnv,
      'TEST_PARKING_VAR_A="from_file"\nTEST_PARKING_VAR_B=second\n',
      "utf-8"
    );

    const prevA = process.env.TEST_PARKING_VAR_A;
    const prevB = process.env.TEST_PARKING_VAR_B;
    process.env.TEST_PARKING_VAR_A = "already_set";
    delete process.env.TEST_PARKING_VAR_B;

    try {
      loadDotEnv(tmpEnv);
      assert.equal(process.env.TEST_PARKING_VAR_A, "already_set");
      assert.equal(process.env.TEST_PARKING_VAR_B, "second");
    } finally {
      if (prevA === undefined) delete process.env.TEST_PARKING_VAR_A;
      else process.env.TEST_PARKING_VAR_A = prevA;
      if (prevB === undefined) delete process.env.TEST_PARKING_VAR_B;
      else process.env.TEST_PARKING_VAR_B = prevB;
      fs.unlinkSync(tmpEnv);
    }
  });

  it("overlays reservations safely when READER_MODE=live and ALLOW_LIVE_WRITES=false", async () => {
    let portalWritesAttempted = 0;
    const passes = [
      {
        id: "8704",
        nombre: "Ajinkya Chudiwal",
        estadoPresencia: "Presente" as const,
        matriculas: ["2706NCH"],
      },
    ];
    const site = {
      ...MALAGA_EQUINSA_SITE,
      totalSlots: 2,
      portalUrl: "https://pta.epc-app.com/",
    };

    const fakeSnap = (): PortalScrapeResult => {
      const built = buildSlotsAndStatus(site, passes, [
        {
          localizador: "LIVE-PORTAL-1",
          titular: "Portal Guest",
          plazaAsignada: "PTA-01",
          matriculas: [],
          status: "confirmed",
          tab: "today",
        },
      ]);
      return {
        status: built.status,
        slots: built.slots,
        passes,
        reservations: [
          {
            localizador: "LIVE-PORTAL-1",
            titular: "Portal Guest",
            plazaAsignada: "PTA-01",
            matriculas: [],
            status: "confirmed",
            tab: "today",
          },
        ],
        meta: {
          totalPasses: 61,
          accessesToday: 12,
          incidentsToday: 1,
          tenant: "REWE",
        },
        extractionMethod: "equinsa-api",
      };
    };

    // Actually 1 Presente + 1 portal reservation = 2/2 full; adjust to 0 portal reservations so 1 slot is free
    const fakeSnapWithOneFree = (): PortalScrapeResult => {
      const built = buildSlotsAndStatus(site, passes, []);
      return {
        status: built.status,
        slots: built.slots,
        passes,
        reservations: [],
        meta: {
          totalPasses: 61,
          accessesToday: 12,
          incidentsToday: 1,
          tenant: "REWE",
        },
        extractionMethod: "equinsa-api",
      };
    };

    let useFullSnap = false;

    const fakeBrowserManager = {
      runWithAuthenticatedPage: async (
        _site: unknown,
        _url: string,
        fn: (page: unknown, session: unknown) => Promise<unknown>
      ) => fn({}, {}),
      close: async () => undefined,
    } as unknown as BrowserManager;

    const fakeReader = {
      scrapePortal: async () =>
        useFullSnap ? fakeSnap() : fakeSnapWithOneFree(),
      createReservationViaUi: async () => {
        portalWritesAttempted++;
        return { localizador: "SHOULD-NOT-HAPPEN", slotCode: "PTA-02" };
      },
      cancelReservationViaUi: async () => {
        portalWritesAttempted++;
        return true;
      },
    } as unknown as EquinsaReader;

    const provider = new BrowserParkingProvider({
      mode: "live",
      browserManager: fakeBrowserManager,
      reader: fakeReader,
      allowLiveWrites: false,
      portalAccount: "Youssef.Ayad@rewe-group.com",
    });

    const statsBefore = await provider.getStats(site);
    assert.equal(statsBefore.totalPasses, 61);
    assert.equal(statsBefore.allowLiveWrites, false);
    assert.equal(statsBefore.availableSlots, 1);

    // Creating reservation uses local overlay (0 portal writes)
    const activeStart = new Date(Date.now() - 60_000).toISOString();
    const activeEnd = new Date(Date.now() + 2 * 3600_000).toISOString();
    const created = await provider.createReservation(site, {
      guestName: "Overlay Visitor",
      guestEmail: "overlay@example.com",
      startTime: activeStart,
      endTime: activeEnd,
    });
    assert.equal(portalWritesAttempted, 0);
    assert.equal(created.source, "local-overlay");
    assert.equal(created.status, "confirmed");

    // Merged status reflects 1 occupied + 1 overlay reserved = 0 available (isFull)
    const statusAfter = await provider.getStatus(site);
    assert.equal(statusAfter.reservedSlots, 1);
    assert.equal(statusAfter.availableSlots, 0);
    assert.equal(statusAfter.isFull, true);

    // Next reservation returns 409 PARKING_FULL
    await assert.rejects(
      () =>
        provider.createReservation(site, {
          guestName: "Second Visitor",
          guestEmail: "second@example.com",
          startTime: activeStart,
          endTime: activeEnd,
        }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 409
    );

    // Cancel overlay reservation without touching live portal
    const cancelled = await provider.cancelReservation(site, created.id);
    assert.equal(cancelled?.status, "cancelled");
    assert.equal(portalWritesAttempted, 0);

    // Trying to cancel a live portal reservation while ALLOW_LIVE_WRITES=false returns 403
    useFullSnap = true;
    await provider.refresh(site);
    await assert.rejects(
      () => provider.cancelReservation(site, "LIVE-PORTAL-1"),
      (err: unknown) => err instanceof ApiError && err.statusCode === 403
    );

    await provider.close();
  });

  it("EquinsaReader paginates /api/base_datos/pas with limit=50 and retries once on 401", async () => {
    let reauthCalls = 0;
    let firstStatsAttempt = true;

    const makeRows = (start: number, count: number) =>
      Array.from({ length: count }, (_, idx) => {
        const id = start + idx + 1;
        return {
          id_pas: id,
          nom: `User`,
          ape: `${id}`,
          nomape: `User ${id}`,
          corele: `user${id}@rewe-group.com`,
          id_tippas: 13,
          id_estpre: id <= 5 ? 3 : 0,
          lismat: `100${id}ABC`,
        };
      });

    const fakePage = {
      url: () => "https://pta.epc-app.com/panel",
      evaluate: async (
        _fn: unknown,
        arg: { pathArg: string; headersArg: Record<string, string> }
      ) => {
        const p = arg.pathArg;
        if (p === "/api/estadisticas_empresa_inquilina") {
          if (firstStatsAttempt) {
            firstStatsAttempt = false;
            return { status: 401, data: null };
          }
          return {
            status: 200,
            data: {
              empresa_inquilina: { id_empinq: 33, nom: "REWE", platot: 23 },
              numero_total_pases: 61,
              total_plazas_ocupadas: 5,
              total_reservas_hoy: 0,
              numero_accesos_hoy: 12,
              numero_incidencias_hoy: 1,
            },
          };
        }
        if (p.startsWith("/api/base_datos/pas")) {
          const decoded = decodeURIComponent(p.split("_ooc=")[1]);
          const ooc = JSON.parse(decoded) as { offset: number; limit: number };
          assert.equal(ooc.limit, 50);
          const rows =
            ooc.offset === 0 ? makeRows(0, 50) : makeRows(50, 11);
          return {
            status: 200,
            data: {
              filas: rows,
              totalFilasDisponibles: 61,
            },
          };
        }
        if (p.startsWith("/api/base_datos/res")) {
          return {
            status: 200,
            data: { filas: [], totalFilasDisponibles: 0 },
          };
        }
        return { status: 404, data: null };
      },
    } as unknown as Page;

    const session: AuthenticatedSessionContext = {
      accessToken: "stale-token",
      authHeaders: { authorization: "Bearer stale-token" },
      reauthenticate: async () => {
        reauthCalls++;
        session.accessToken = "fresh-token";
        session.authHeaders = { authorization: "Bearer fresh-token" };
        return "fresh-token";
      },
    };

    const reader = new EquinsaReader(new AgenticExtractor());
    const result = await reader.scrapePortal(
      fakePage,
      MALAGA_EQUINSA_SITE,
      session
    );

    assert.equal(reauthCalls, 1);
    assert.equal(result.extractionMethod, "equinsa-api");
    assert.equal(result.passes.length, 61);
    assert.equal(result.status.totalSlots, 23);
    assert.equal(result.status.occupiedSlots, 5);
    assert.equal(result.status.availableSlots, 18);
    assert.equal(result.meta.totalPasses, 61);
  });
});
