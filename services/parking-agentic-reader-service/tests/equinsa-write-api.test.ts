import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Page } from "playwright-core";
import { AgenticExtractor } from "../src/agent/agenticExtractor.js";
import type {
  AuthenticatedSessionContext,
  BrowserManager,
} from "../src/agent/browserManager.js";
import {
  EquinsaReader,
  classifyEquinsaReservation,
  parseInsertedId,
  splitGuestName,
  splitIntoEquinsaSegments,
} from "../src/agent/equinsaReader.js";
import { BrowserParkingProvider } from "../src/providers/browserProvider.js";
import { MALAGA_EQUINSA_SITE } from "../src/sites/malagaEquinsa.js";
import { ApiError } from "../src/types.js";

function createMockSession(): AuthenticatedSessionContext {
  return {
    accessToken: "mock-jwt-token",
    authHeaders: { authorization: "Bearer mock-jwt-token" },
    reauthenticate: async () => "mock-jwt-token",
  };
}

describe("Equinsa SPA Write API (create, multi-day split, plates, rollback, delete)", () => {
  it("splitGuestName and splitIntoEquinsaSegments handle single-day and 3-day visitor bookings", () => {
    assert.deepEqual(splitGuestName("Elena Navarro López"), {
      nom: "Elena",
      ape: "Navarro López",
    });
    assert.deepEqual(splitGuestName("Madonna"), {
      nom: "Madonna",
      ape: "-",
    });

    const single = splitIntoEquinsaSegments(
      "2026-12-10T09:00:00Z",
      "2026-12-10T17:00:00Z",
      { nowMs: Date.parse("2026-12-10T08:00:00Z"), timeZone: "Europe/Madrid" }
    );
    assert.equal(single.length, 1);
    assert.equal(single[0].fechorini, "2026-12-10 10:00:00");
    assert.equal(single[0].fechorfin, "2026-12-10 18:00:59");

    // 3-day booking splits into 3 segments <= 24h each with :00 / :59 seconds
    const multi = splitIntoEquinsaSegments(
      "2026-12-10T09:00:00Z",
      "2026-12-12T17:00:00Z",
      { nowMs: Date.parse("2026-12-10T08:00:00Z"), timeZone: "Europe/Madrid" }
    );
    assert.equal(multi.length, 3);
    assert.equal(multi[0].fechorini, "2026-12-10 10:00:00");
    assert.equal(multi[0].fechorfin, "2026-12-10 23:59:59");
    assert.equal(multi[1].fechorini, "2026-12-11 00:00:00");
    assert.equal(multi[1].fechorfin, "2026-12-11 23:59:59");
    assert.equal(multi[2].fechorini, "2026-12-12 00:00:00");
    assert.equal(multi[2].fechorfin, "2026-12-12 18:00:59");
  });

  it("creates temp pass, attaches multiple plates via idepas, splits 3-day booking, reads loc, and cancels with temp-pass cleanup", async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const createdPasses = new Map<number, Record<string, unknown>>();
    const createdRes = new Map<number, Record<string, unknown>>();
    let nextPasId = 9001;
    let nextResId = 5001;

    const fakePage = {
      url: () => "https://pta.epc-app.com/panel",
      evaluate: async (
        _fn: unknown,
        arg: {
          pathArg: string;
          methodArg: string;
          bodyArg?: string;
        }
      ) => {
        const body = arg.bodyArg ? JSON.parse(arg.bodyArg) : undefined;
        calls.push({ method: arg.methodArg, path: arg.pathArg, body });

        if (arg.methodArg === "POST" && arg.pathArg === "/api/base_datos/pas") {
          const id = nextPasId++;
          createdPasses.set(id, { id_pas: id, ...body });
          return {
            status: 200,
            data: { campo_id: "id_pas", id_registro_insertado: id },
          };
        }

        if (arg.methodArg === "GET" && arg.pathArg.startsWith("/api/zonas_acceso_pase")) {
          return {
            status: 200,
            data: [{ id_zon: 3, nom: "I+D6 - PTA I+D6" }],
          };
        }

        if (arg.methodArg === "GET" && arg.pathArg.startsWith("/api/base_datos/idepas")) {
          return {
            status: 200,
            data: {
              definicionCampos: {
                id_tipidepas: {
                  dominio_valores: { "1": "Matrícula", "2": "Tarjeta" },
                },
              },
              filas: [],
            },
          };
        }

        if (arg.methodArg === "PATCH" && arg.pathArg === "/api/base_datos/idepas") {
          return { status: 200, data: { ok: true } };
        }

        if (arg.methodArg === "POST" && arg.pathArg === "/api/base_datos/res") {
          const id = nextResId++;
          createdRes.set(id, {
            ...body,
            id_res: id,
            loc: `EQ-${id}`,
            id_estres: 0,
            plaasi: "PTA-12",
          });
          return {
            status: 200,
            data: { campo_id: "id_res", id_registro_insertado: id },
          };
        }

        if (arg.methodArg === "GET" && arg.pathArg.startsWith("/api/base_datos/res")) {
          return {
            status: 200,
            data: {
              filas: Array.from(createdRes.values()),
              totalFilasDisponibles: createdRes.size,
            },
          };
        }

        if (arg.methodArg === "GET" && arg.pathArg.startsWith("/api/base_datos/pas")) {
          return {
            status: 200,
            data: {
              filas: Array.from(createdPasses.values()),
              totalFilasDisponibles: createdPasses.size,
            },
          };
        }

        if (arg.methodArg === "DELETE" && arg.pathArg.startsWith("/api/base_datos/res?id_res=")) {
          const id = Number(arg.pathArg.split("id_res=")[1]);
          createdRes.delete(id);
          return { status: 200, data: { ok: true } };
        }

        if (arg.methodArg === "DELETE" && arg.pathArg.startsWith("/api/base_datos/pas?id_pas=")) {
          const id = Number(arg.pathArg.split("id_pas=")[1]);
          createdPasses.delete(id);
          return { status: 200, data: { ok: true } };
        }

        return { status: 404, data: null };
      },
    } as unknown as Page;

    const reader = new EquinsaReader(new AgenticExtractor());
    const session = createMockSession();

    const baseDay = new Date(Date.now() + 2 * 24 * 3600_000)
      .toISOString()
      .slice(0, 10);
    const endDay = new Date(Date.now() + 4 * 24 * 3600_000)
      .toISOString()
      .slice(0, 10);
    const startFuture = `${baseDay}T09:00:00Z`;
    const endThreeDays = `${endDay}T17:00:00Z`;

    const created = await reader.createReservationViaApi(
      fakePage,
      MALAGA_EQUINSA_SITE,
      {
        guestName: "Carlos Méndez",
        guestEmail: "carlos@partner.example",
        licensePlate: "1234ABC, 5678DEF",
        startTime: startFuture,
        endTime: endThreeDays,
        requestedBy: "Youssef Ayad",
        notes: "3-day audit",
      },
      "PTA-01",
      session
    );

    assert.equal(created.localizador, "EQ-5001");
    assert.equal(created.slotCode, "PTA-12");
    assert.equal(created.idPas, 9001);
    assert.equal(created.idResList?.length, 3);

    // Verify temp pass payload
    const pasCall = calls.find(
      (c) => c.method === "POST" && c.path === "/api/base_datos/pas"
    );
    assert.ok(pasCall);
    assert.deepEqual(pasCall.body, {
      id_empinq: 33,
      nom: "Carlos",
      ape: "Méndez",
      corele: "carlos@partner.example",
      id_tippas: 14,
      id_estpre: 0,
      blo: 0,
      obs: "[REWE-ParkingTA] Host: Youssef Ayad 3-day audit",
    });

    // Verify multiple plates attached via PATCH /api/base_datos/idepas
    const plateCall = calls.find(
      (c) => c.method === "PATCH" && c.path === "/api/base_datos/idepas"
    );
    assert.deepEqual(plateCall?.body, {
      insertar: [
        { id_pas: 9001, id_tipidepas: 1, ide: "1234ABC" },
        { id_pas: 9001, id_tipidepas: 1, ide: "5678DEF" },
      ],
      actualizar: [],
      eliminar: [],
    });

    // Cancel by Localizador -> deletes all 3 segment reservations + temp pass 9001
    const deleted = await reader.cancelReservationViaApi(
      fakePage,
      session,
      "EQ-5001",
      { idPas: created.idPas, idResList: created.idResList }
    );
    assert.equal(deleted, true);
    assert.equal(createdRes.size, 0);
    assert.equal(createdPasses.size, 0);
  });

  it("rolls back created segments and temporary pass if POST /api/base_datos/res fails", async () => {
    const deletedRes: number[] = [];
    const deletedPasses: number[] = [];
    let resAttempt = 0;

    const fakePage = {
      url: () => "https://pta.epc-app.com/panel",
      evaluate: async (
        _fn: unknown,
        arg: { pathArg: string; methodArg: string }
      ) => {
        if (arg.methodArg === "POST" && arg.pathArg === "/api/base_datos/pas") {
          return {
            status: 200,
            data: { campo_id: "id_pas", id_registro_insertado: 9111 },
          };
        }
        if (arg.methodArg === "POST" && arg.pathArg === "/api/base_datos/res") {
          resAttempt++;
          if (resAttempt === 1) {
            return {
              status: 200,
              data: { campo_id: "id_res", id_registro_insertado: 6001 },
            };
          }
          return {
            status: 400,
            data: { codigo_error: "c193" },
            error: JSON.stringify({ codigo_error: "c193" }),
          };
        }
        if (arg.methodArg === "DELETE" && arg.pathArg.startsWith("/api/base_datos/res?id_res=")) {
          deletedRes.push(Number(arg.pathArg.split("id_res=")[1]));
          return { status: 200, data: { ok: true } };
        }
        if (arg.methodArg === "DELETE" && arg.pathArg.startsWith("/api/base_datos/pas?id_pas=")) {
          deletedPasses.push(Number(arg.pathArg.split("id_pas=")[1]));
          return { status: 200, data: { ok: true } };
        }
        return { status: 200, data: {} };
      },
    } as unknown as Page;

    const reader = new EquinsaReader(new AgenticExtractor());
    const session = createMockSession();

    const startFuture = new Date(Date.now() + 3600_000).toISOString();
    const endTwoDays = new Date(Date.now() + 2 * 24 * 3600_000).toISOString();

    await assert.rejects(
      () =>
        reader.createReservationViaApi(
          fakePage,
          MALAGA_EQUINSA_SITE,
          {
            guestName: "Rollback Guest",
            guestEmail: "rb@example.com",
            startTime: startFuture,
            endTime: endTwoDays,
          },
          "PTA-02",
          session
        ),
      (err: unknown) => err instanceof ApiError && err.statusCode === 409
    );

    assert.deepEqual(deletedRes, [6001]);
    assert.deepEqual(deletedPasses, [9111]);
  });

  it("BrowserParkingProvider invalidates cache on live write & delete when ALLOW_LIVE_WRITES=true", async () => {
    let scrapeCount = 0;
    const reader = {
      scrapePortal: async () => {
        scrapeCount++;
        return {
          status: {
            totalSlots: 23,
            availableSlots: 18,
            occupiedSlots: 5,
            reservedSlots: 0,
            isFull: false,
            lastUpdated: new Date().toISOString(),
          },
          slots: [
            {
              id: "malaga-equinsa:PTA-01",
              code: "PTA-01",
              floor: -1,
              type: "electric" as const,
              status: "available" as const,
            },
          ],
          passes: [],
          reservations: [],
          meta: {
            totalPasses: 61,
            accessesToday: 12,
            incidentsToday: 0,
            tenant: "REWE",
          },
          extractionMethod: "equinsa-api" as const,
        };
      },
      createReservationViaUi: async () => ({
        localizador: "EQ-777",
        slotCode: "PTA-01",
        idPas: 9500,
        idResList: [777],
      }),
      cancelReservationViaUi: async (
        _p: unknown,
        _s: unknown,
        _id: string,
        _sess: unknown,
        tracked?: { idPas?: number; idResList?: number[] }
      ) => {
        assert.equal(tracked?.idPas, 9500);
        assert.deepEqual(tracked?.idResList, [777]);
        return true;
      },
    } as unknown as EquinsaReader;

    const fakeBm = {
      runWithAuthenticatedPage: async (
        _site: unknown,
        _url: string,
        fn: (page: unknown, session: unknown) => Promise<unknown>
      ) => fn({}, createMockSession()),
      close: async () => undefined,
    } as unknown as BrowserManager;

    const provider = new BrowserParkingProvider({
      mode: "live",
      browserManager: fakeBm,
      reader,
      allowLiveWrites: true,
      cacheTtlMs: 60000,
    });

    const site = {
      ...MALAGA_EQUINSA_SITE,
      portalUrl: "https://pta.epc-app.com/",
    };

    await provider.getStatus(site);
    assert.equal(scrapeCount, 1);

    // Cached read does not re-scrape
    await provider.getStatus(site);
    assert.equal(scrapeCount, 1);

    const created = await provider.createReservation(site, {
      guestName: "Live Guest",
      guestEmail: "live@example.com",
      startTime: "2026-12-10T09:00:00Z",
      endTime: "2026-12-10T17:00:00Z",
    });
    assert.equal(created.id, "EQ-777");
    assert.equal(created.source, "portal");

    // Cache was invalidated by createReservation
    await provider.getStatus(site);
    assert.equal(scrapeCount, 3); // 1 initial + 1 pre-write check + 1 post-invalidation read

    const cancelled = await provider.cancelReservation(site, "EQ-777");
    assert.equal(cancelled?.status, "cancelled");

    // Cache was invalidated by cancelReservation
    await provider.getStatus(site);
    assert.equal(scrapeCount, 4);

    await provider.close();
  });

  it("handles numeric-string IDs, HTTP 200 recovery via GET /res, and stateless cancellation cleanup", async () => {
    assert.equal(parseInsertedId({ id_registro_insertado: "9888" }), 9888);
    assert.equal(parseInsertedId({ campo_id: "id_res", id_res: "555" }), 555);

    const createdPasses = new Map<number, Record<string, unknown>>();
    const createdRes = new Map<number, Record<string, unknown>>();

    const fakePage = {
      url: () => "https://pta.epc-app.com/panel",
      evaluate: async (
        _fn: unknown,
        arg: { pathArg: string; methodArg: string; bodyArg?: string }
      ) => {
        const body = arg.bodyArg ? JSON.parse(arg.bodyArg) : undefined;
        if (arg.methodArg === "POST" && arg.pathArg === "/api/base_datos/pas") {
          createdPasses.set(9888, { id_pas: "9888", ...body });
          // Numeric string ID
          return {
            status: 200,
            data: { campo_id: "id_pas", id_registro_insertado: "9888" },
          };
        }
        if (arg.methodArg === "GET" && arg.pathArg.startsWith("/api/zonas_acceso_pase")) {
          return { status: 200, data: [{ id_zon: 3 }] };
        }
        if (arg.methodArg === "POST" && arg.pathArg === "/api/base_datos/res") {
          // Simulate Equinsa returning HTTP 200 without id_registro_insertado in body
          createdRes.set(7777, {
            ...body,
            id_res: "7777",
            id_pas: "9888",
            loc: "EQ-STR-7777",
            id_estres: 0,
            plaasi: "-",
          });
          return { status: 200, data: {} };
        }
        if (arg.methodArg === "GET" && arg.pathArg.startsWith("/api/base_datos/res")) {
          return {
            status: 200,
            data: { filas: Array.from(createdRes.values()) },
          };
        }
        if (arg.methodArg === "GET" && arg.pathArg.startsWith("/api/base_datos/pas")) {
          return {
            status: 200,
            data: { filas: Array.from(createdPasses.values()) },
          };
        }
        if (arg.methodArg === "DELETE" && arg.pathArg.startsWith("/api/base_datos/res?id_res=")) {
          const id = Number(arg.pathArg.split("id_res=")[1]);
          createdRes.delete(id);
          return { status: 200, data: { ok: true } };
        }
        if (arg.methodArg === "DELETE" && arg.pathArg.startsWith("/api/base_datos/pas?id_pas=")) {
          const id = Number(arg.pathArg.split("id_pas=")[1]);
          createdPasses.delete(id);
          return { status: 200, data: { ok: true } };
        }
        return { status: 200, data: {} };
      },
    } as unknown as Page;

    const reader = new EquinsaReader(new AgenticExtractor());
    const session = createMockSession();

    const startFuture = new Date(Date.now() + 3600_000).toISOString();
    const endFuture = new Date(Date.now() + 7200_000).toISOString();

    const created = await reader.createReservationViaApi(
      fakePage,
      MALAGA_EQUINSA_SITE,
      {
        guestName: "StringId Guest",
        guestEmail: "str@example.com",
        startTime: startFuture,
        endTime: endFuture,
      },
      "PTA-03",
      session
    );

    assert.equal(created.localizador, "EQ-STR-7777");
    assert.equal(created.idPas, 9888);
    assert.deepEqual(created.idResList, [7777]);

    // Stateless cancellation (no tracked metadata, simulating restart)
    const deleted = await reader.cancelReservationViaApi(
      fakePage,
      session,
      "EQ-STR-7777"
    );
    assert.equal(deleted, true);
    assert.equal(createdRes.size, 0);
    assert.equal(createdPasses.size, 0);
  });

  it("marks same-day past-end reservation as expired immediately even when previously cached as confirmed", async () => {
    // 2026-12-01 22:15:00 Europe/Madrid (UTC+1 -> 21:15:00Z)
    let fakeNowMs = Date.parse("2026-12-01T20:59:00Z"); // 21:59:00 Madrid

    const directCheck = classifyEquinsaReservation(
      {
        idEstres: 0,
        startTime: "2026-12-01 21:58:00",
        endTime: "2026-12-01 22:00:59",
      },
      Date.parse("2026-12-01T21:15:00Z") // 22:15:00 Madrid
    );
    assert.deepEqual(directCheck, { status: "expired", tab: "expired" });

    // Simulate Equinsa portal returning id_estres=0 for 21:58:00 -> 22:00:59
    const fakePortalRes = {
      id: "87777",
      localizador: "26.33.4.EP",
      titular: "Test Visitor",
      fechaInicio: "2026-12-01 21:58:00",
      fechaFin: "2026-12-01 22:00:59",
      plazaAsignada: "PTA-01",
      matriculas: ["123ABC"],
      status: "confirmed" as const,
      tab: "today" as const,
    };

    const reader = {
      scrapePortal: async () => ({
        status: {
          totalSlots: 23,
          availableSlots: 22,
          occupiedSlots: 0,
          reservedSlots: 1,
          isFull: false,
          lastUpdated: new Date(fakeNowMs).toISOString(),
        },
        slots: [
          {
            id: "malaga-equinsa:PTA-01",
            code: "PTA-01",
            floor: -1,
            type: "electric" as const,
            status: "reserved" as const,
          },
        ],
        passes: [],
        reservations: [fakePortalRes],
        meta: {
          totalPasses: 61,
          accessesToday: 0,
          incidentsToday: 0,
          tenant: "REWE",
        },
        extractionMethod: "equinsa-api" as const,
      }),
    } as unknown as EquinsaReader;

    const fakeBm = {
      runWithAuthenticatedPage: async (
        _site: unknown,
        _url: string,
        fn: (page: unknown, session: unknown) => Promise<unknown>
      ) => fn({}, createMockSession()),
      close: async () => undefined,
    } as unknown as BrowserManager;

    const provider = new BrowserParkingProvider({
      mode: "live",
      browserManager: fakeBm,
      reader,
      allowLiveWrites: true,
      cacheTtlMs: 60000,
      nowFn: () => fakeNowMs,
    });

    const site = {
      ...MALAGA_EQUINSA_SITE,
      portalUrl: "https://pta.epc-app.com/",
    };

    // At 21:59:00 Madrid, populate reservationsById cache via getReservation -> "confirmed"
    const beforeExpiry = await provider.getReservation(site, "26.33.4.EP");
    assert.equal(beforeExpiry?.status, "confirmed");

    // Advance clock to 22:15:00 Madrid (same day, past 22:00:59)
    fakeNowMs = Date.parse("2026-12-01T21:15:00Z");

    const singleAfter = await provider.getReservation(site, "26.33.4.EP");
    assert.equal(singleAfter?.status, "expired");

    const todayList = await provider.getDetailedReservations(site, {
      tab: "today",
    });
    assert.equal(todayList.length, 0);

    const expiredList = await provider.getDetailedReservations(site, {
      tab: "expired",
    });
    assert.equal(expiredList.length, 1);
    assert.equal(expiredList[0].localizador, "26.33.4.EP");
    assert.equal(expiredList[0].status, "expired");
    assert.equal(expiredList[0].tab, "expired");

    await provider.close();
  });
});
