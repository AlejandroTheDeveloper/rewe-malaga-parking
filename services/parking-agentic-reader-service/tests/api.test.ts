import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { startService, type RunningService } from "../src/index.js";

describe("OpenAPI REST API (mock mode & multi-site)", () => {
  let svc: RunningService;
  let tempSitesPath: string;

  before(async () => {
    tempSitesPath = path.join(
      os.tmpdir(),
      `rewe-sites-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
    );
    fs.writeFileSync(
      tempSitesPath,
      JSON.stringify({
        sites: [
          {
            id: "cologne-hq",
            name: "REWE Cologne HQ",
            location: "Cologne, Germany",
            tenant: "REWE",
            portalType: "generic",
            totalSlots: 2,
            slotPrefix: "CGN-",
            floors: [1],
            selectors: {},
          },
        ],
      }),
      "utf-8"
    );

    svc = await startService({
      port: 0,
      readerMode: "mock",
      sitesConfigPath: tempSitesPath,
      cacheTtlMs: 5000,
    });
  });

  after(async () => {
    await svc.stop();
    if (fs.existsSync(tempSitesPath)) {
      fs.unlinkSync(tempSitesPath);
    }
  });

  it("GET /api/v1/health returns 200 ok with ISO timestamp", async () => {
    const res = await fetch(`${svc.baseUrl}/api/v1/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: string; timestamp: string };
    assert.equal(body.status, "ok");
    assert.ok(!Number.isNaN(Date.parse(body.timestamp)));
  });

  it("GET /api/v1/openapi.json returns OpenAPI 3.0.3 spec", async () => {
    const res = await fetch(`${svc.baseUrl}/api/v1/openapi.json`);
    assert.equal(res.status, 200);
    const spec = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
    assert.equal(spec.openapi, "3.0.3");
    assert.ok(spec.paths["/api/v1/parking/status"]);
  });

  it("GET /api/v1/sites lists malaga-equinsa and configured JSON sites", async () => {
    const res = await fetch(`${svc.baseUrl}/api/v1/sites`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      defaultSiteId: string;
      sites: Array<{ id: string }>;
    };
    assert.equal(data.defaultSiteId, "malaga-equinsa");
    const ids = data.sites.map((s) => s.id);
    assert.ok(ids.includes("malaga-equinsa"));
    assert.ok(ids.includes("cologne-hq"));
  });

  it("GET /api/v1/parking/status & /slots return valid schema and filter by status", async () => {
    const statusRes = await fetch(`${svc.baseUrl}/api/v1/parking/status`);
    assert.equal(statusRes.status, 200);
    const status = (await statusRes.json()) as {
      totalSlots: number;
      availableSlots: number;
      occupiedSlots: number;
      reservedSlots: number;
      isFull: boolean;
      lastUpdated: string;
    };
    assert.equal(status.totalSlots, 23);
    assert.equal(status.occupiedSlots, 3);
    assert.equal(status.reservedSlots, 1);
    assert.equal(status.availableSlots, 19);
    assert.equal(status.isFull, false);

    const availRes = await fetch(
      `${svc.baseUrl}/api/v1/parking/slots?status=available`
    );
    assert.equal(availRes.status, 200);
    const availSlots = (await availRes.json()) as Array<{
      id: string;
      code: string;
      floor: number;
      type: string;
      status: string;
    }>;
    assert.equal(availSlots.length, 19);
    assert.ok(availSlots.every((s) => s.status === "available"));

    const badRes = await fetch(
      `${svc.baseUrl}/api/v1/parking/slots?status=bogus`
    );
    assert.equal(badRes.status, 400);

    // Rich endpoints: /stats, /passes?q=, /reservations?tab=&q=
    const statsRes = await fetch(`${svc.baseUrl}/api/v1/parking/stats`);
    assert.equal(statsRes.status, 200);
    const stats = (await statsRes.json()) as {
      totalSlots: number;
      totalPasses: number;
      tenant: string;
      mode: string;
      allowLiveWrites: boolean;
    };
    assert.equal(stats.totalSlots, 23);
    assert.equal(stats.totalPasses, 6);
    assert.equal(stats.tenant, "REWE");
    assert.equal(stats.mode, "mock");

    const passesRes = await fetch(
      `${svc.baseUrl}/api/v1/parking/passes?q=ajinkya`
    );
    assert.equal(passesRes.status, 200);
    const passesBody = (await passesRes.json()) as {
      passes: Array<{ nombre: string; estadoPresencia: string; matriculas: string[] }>;
    };
    assert.equal(passesBody.passes.length, 1);
    assert.equal(passesBody.passes[0].nombre, "Ajinkya Chudiwal");
    assert.equal(passesBody.passes[0].estadoPresencia, "Presente");

    const resList = await fetch(
      `${svc.baseUrl}/api/v1/parking/reservations?tab=today&q=maria`
    );
    assert.equal(resList.status, 200);
    const resListBody = (await resList.json()) as {
      reservations: Array<{ localizador: string; guestName: string }>;
    };
    assert.equal(resListBody.reservations.length, 1);
    assert.equal(resListBody.reservations[0].localizador, "REWE-1001");
  });

  it("POST/GET/DELETE /api/v1/parking/reservations full lifecycle + 400 + 404", async () => {
    // 400 invalid email
    const badRes = await fetch(`${svc.baseUrl}/api/v1/parking/reservations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        guestName: "Invalid Guest",
        guestEmail: "not-an-email",
        startTime: "2026-12-01T10:00:00Z",
        endTime: "2026-12-01T16:00:00Z",
      }),
    });
    assert.equal(badRes.status, 400);

    // 201 create
    const createRes = await fetch(`${svc.baseUrl}/api/v1/parking/reservations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        guestName: "Elena Navarro",
        guestEmail: "elena@visitor.example",
        licensePlate: "9988ZZZ",
        startTime: "2026-12-01T10:00:00Z",
        endTime: "2026-12-01T16:00:00Z",
        requestedBy: "Youssef Ayad",
        notes: "Supplier workshop",
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as {
      id: string;
      guestName: string;
      guestEmail: string;
      licensePlate: string;
      slotCode: string;
      status: string;
      shareableLink: string;
    };
    assert.ok(created.id.startsWith("REWE-"));
    assert.equal(created.guestName, "Elena Navarro");
    assert.equal(created.status, "confirmed");
    assert.ok(created.slotCode.startsWith("PTA-"));
    assert.ok(created.shareableLink.includes(created.id));

    // GET by ID
    const getRes = await fetch(
      `${svc.baseUrl}/api/v1/parking/reservations/${created.id}`
    );
    assert.equal(getRes.status, 200);
    const fetched = (await getRes.json()) as { id: string; status: string };
    assert.equal(fetched.id, created.id);
    assert.equal(fetched.status, "confirmed");

    // DELETE cancel
    const delRes = await fetch(
      `${svc.baseUrl}/api/v1/parking/reservations/${created.id}`,
      { method: "DELETE" }
    );
    assert.equal(delRes.status, 200);
    const cancelled = (await delRes.json()) as {
      status: string;
      reservation: { id: string; status: string };
    };
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.reservation.status, "cancelled");

    // 404 on unknown ID
    const missingGet = await fetch(
      `${svc.baseUrl}/api/v1/parking/reservations/NOPE-9999`
    );
    assert.equal(missingGet.status, 404);

    const missingDel = await fetch(
      `${svc.baseUrl}/api/v1/parking/reservations/NOPE-9999`,
      { method: "DELETE" }
    );
    assert.equal(missingDel.status, 404);
  });

  it("returns 409 when site capacity is full and 404 for unknown site", async () => {
    // cologne-hq has 2 totalSlots, 1 seeded reservation -> 1 remaining
    const r1 = await fetch(
      `${svc.baseUrl}/api/v1/parking/reservations?site=cologne-hq`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          guestName: "Guest One",
          guestEmail: "g1@example.com",
          startTime: "2026-12-01T10:00:00Z",
          endTime: "2026-12-01T12:00:00Z",
        }),
      }
    );
    assert.equal(r1.status, 201);

    const statusRes = await fetch(
      `${svc.baseUrl}/api/v1/parking/refresh?site=cologne-hq`,
      { method: "POST" }
    );
    assert.equal(statusRes.status, 200);
    const status = (await statusRes.json()) as { isFull: boolean; availableSlots: number };
    assert.equal(status.isFull, true);
    assert.equal(status.availableSlots, 0);

    // Next reservation must return 409
    const r2 = await fetch(
      `${svc.baseUrl}/api/v1/parking/reservations?site=cologne-hq`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          guestName: "Guest Two",
          guestEmail: "g2@example.com",
          startTime: "2026-12-01T10:00:00Z",
          endTime: "2026-12-01T12:00:00Z",
        }),
      }
    );
    assert.equal(r2.status, 409);

    const unknownSite = await fetch(
      `${svc.baseUrl}/api/v1/parking/status?site=nonexistent`
    );
    assert.equal(unknownSite.status, 404);
  });
});
