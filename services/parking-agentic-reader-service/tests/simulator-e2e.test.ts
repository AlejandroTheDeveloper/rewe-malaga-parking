import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startService, type RunningService } from "../src/index.js";

describe("Playwright E2E against MockEquinsaPortal (simulator mode)", () => {
  let svc: RunningService;

  before(async () => {
    svc = await startService({
      port: 0,
      readerMode: "simulator",
      cacheTtlMs: 15000,
      headless: true,
    });
  });

  after(async () => {
    await svc.stop();
  });

  it("logs in via real browser, scrapes Pases & Reservas, creates & cancels reservation via modal UI, and enforces 409 when full", async () => {
    assert.ok(svc.simulator, "Simulator should be running in simulator mode");

    // 1. Live browser scrape via /api/v1/parking/status
    const statusRes = await fetch(`${svc.baseUrl}/api/v1/parking/status`);
    assert.equal(statusRes.status, 200);
    const initialStatus = (await statusRes.json()) as {
      totalSlots: number;
      occupiedSlots: number;
      reservedSlots: number;
      availableSlots: number;
      isFull: boolean;
    };
    assert.equal(initialStatus.totalSlots, 23);
    assert.equal(initialStatus.occupiedSlots, 3);
    assert.equal(initialStatus.reservedSlots, 1);
    assert.equal(initialStatus.availableSlots, 19);
    assert.equal(initialStatus.isFull, false);

    // 2. Query slots by status
    const occupiedRes = await fetch(
      `${svc.baseUrl}/api/v1/parking/slots?status=occupied`
    );
    assert.equal(occupiedRes.status, 200);
    const occupiedSlots = (await occupiedRes.json()) as Array<{
      code: string;
      status: string;
    }>;
    assert.equal(occupiedSlots.length, 3);

    // 3. Create reservation through Playwright modal UI ("Añadir reserva")
    const now = Date.now();
    const startWindow = new Date(now - 60_000).toISOString();
    const endWindow = new Date(now + 2 * 3600_000).toISOString();
    const createRes = await fetch(`${svc.baseUrl}/api/v1/parking/reservations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        guestName: "Sofia Martínez",
        guestEmail: "sofia.martinez@partner.example",
        licensePlate: "3344LMN",
        startTime: startWindow,
        endTime: endWindow,
        requestedBy: "Youssef Ayad",
        notes: "Browser E2E visitor",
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
    assert.match(created.id, /^REWE-\d+$/);
    assert.equal(created.guestName, "Sofia Martínez");
    assert.equal(created.status, "confirmed");
    assert.ok(created.slotCode.startsWith("PTA-"));

    // 4. Refresh status via live browser scrape and verify reserved count incremented
    const refreshRes = await fetch(`${svc.baseUrl}/api/v1/parking/refresh`, {
      method: "POST",
    });
    assert.equal(refreshRes.status, 200);
    const afterCreateStatus = (await refreshRes.json()) as {
      occupiedSlots: number;
      reservedSlots: number;
      availableSlots: number;
    };
    assert.equal(afterCreateStatus.occupiedSlots, 3);
    assert.equal(afterCreateStatus.reservedSlots, 2);
    assert.equal(afterCreateStatus.availableSlots, 18);

    // 5. Read reservation back via GET
    const getRes = await fetch(
      `${svc.baseUrl}/api/v1/parking/reservations/${created.id}`
    );
    assert.equal(getRes.status, 200);
    const fetched = (await getRes.json()) as { id: string; slotCode: string };
    assert.equal(fetched.id, created.id);
    assert.equal(fetched.slotCode, created.slotCode);

    // 6. Cancel reservation via Playwright UI ("Eliminar")
    const delRes = await fetch(
      `${svc.baseUrl}/api/v1/parking/reservations/${created.id}`,
      { method: "DELETE" }
    );
    assert.equal(delRes.status, 200);
    const delBody = (await delRes.json()) as {
      status: string;
      reservation: { id: string; status: string };
    };
    assert.equal(delBody.status, "cancelled");
    assert.equal(delBody.reservation.status, "cancelled");

    // Verify portal scrape reflects cancellation
    const afterCancelRes = await fetch(
      `${svc.baseUrl}/api/v1/parking/status?refresh=true`
    );
    assert.equal(afterCancelRes.status, 200);
    const afterCancelStatus = (await afterCancelRes.json()) as {
      reservedSlots: number;
      availableSlots: number;
    };
    assert.equal(afterCancelStatus.reservedSlots, 1);
    assert.equal(afterCancelStatus.availableSlots, 19);

    // 7. Simulate full parking capacity (3 occupied + 1 reserved = 4, reduce totalSlots to 4)
    svc.simulator.setTotalSpots(4);
    const malagaSite = svc.siteRegistry.getSite("malaga-equinsa");
    malagaSite.totalSlots = 4;

    const fullRes = await fetch(`${svc.baseUrl}/api/v1/parking/reservations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        guestName: "Overflow Visitor",
        guestEmail: "overflow@partner.example",
        startTime: "2026-12-01T11:00:00Z",
        endTime: "2026-12-01T14:00:00Z",
      }),
    });
    assert.equal(fullRes.status, 409);
  });
});
