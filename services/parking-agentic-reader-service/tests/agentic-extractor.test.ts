import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AgenticExtractor,
  parseHtmlToSnapshot,
} from "../src/agent/agenticExtractor.js";
import { MALAGA_EQUINSA_SITE } from "../src/sites/malagaEquinsa.js";
import { Mutex } from "../src/utils/mutex.js";
import { TtlCache } from "../src/utils/ttlCache.js";

describe("AgenticExtractor, TtlCache, and Mutex", () => {
  it("extracts parking passes & reservations heuristically when GEMINI_API_KEY is absent", async () => {
    const html = `
      <html>
        <head><title>REWE Parking Portal</title></head>
        <body>
          <h1>Málaga TechPark PTA</h1>
          <table>
            <thead>
              <tr><th>Nombre</th><th>Estado presencia</th><th>Nº de plaza</th><th>Matrícula</th></tr>
            </thead>
            <tbody>
              <tr><td>Ana Gómez</td><td>Presente</td><td>PTA-01</td><td>1234ABC</td></tr>
              <tr><td>Luis Pérez</td><td>Indefinido</td><td>PTA-02</td><td>5678DEF</td></tr>
            </tbody>
          </table>
          <table>
            <thead>
              <tr><th>Localizador</th><th>Titular</th><th>Plaza</th><th>Matrícula</th></tr>
            </thead>
            <tbody>
              <tr><td>REWE-777</td><td>External Guest</td><td>PTA-11</td><td>9999XYZ</td></tr>
            </tbody>
          </table>
        </body>
      </html>
    `;

    const snapshot = parseHtmlToSnapshot(html, "https://portal.example.com");
    const extractor = new AgenticExtractor();
    assert.equal(extractor.isLlmEnabled(), false);

    const result = await extractor.extractParkingData(snapshot, MALAGA_EQUINSA_SITE);
    assert.equal(result.source, "heuristic");
    assert.equal(result.passes.length, 2);
    assert.equal(result.passes[0].estadoPresencia, "Presente");
    assert.equal(result.passes[1].estadoPresencia, "Indefinido");
    assert.equal(result.reservations.length, 1);
    assert.equal(result.reservations[0].localizador, "REWE-777");
  });

  it("uses Gemini REST API with bounded retry when GEMINI_API_KEY is configured", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls++;
      if (calls === 1) {
        // First attempt returns malformed JSON to test retry loop
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "{bad json" }] } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      explicitCounts: { totalSlots: 20, occupiedSlots: 5, reservedSlots: 2, availableSlots: 13 },
                      passes: [
                        { nombre: "Carlos Ruiz", estadoPresencia: "Presente", numeroPlaza: "PTA-01", matriculas: ["1111BBB"] },
                      ],
                      reservations: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const extractor = new AgenticExtractor({
      geminiApiKey: "test-gemini-key",
      fetchImpl: mockFetch,
      maxAttempts: 2,
    });
    assert.equal(extractor.isLlmEnabled(), true);

    const snapshot = parseHtmlToSnapshot("<html><body><p>Portal changed layout</p></body></html>");
    const result = await extractor.extractParkingData(snapshot, MALAGA_EQUINSA_SITE);
    assert.equal(calls, 2);
    assert.equal(result.source, "gemini");
    assert.equal(result.passes.length, 1);
    assert.equal(result.explicitCounts?.availableSlots, 13);
  });

  it("identifies form selectors heuristically", async () => {
    const html = `
      <form>
        <input id="guest-input" name="titular" type="text" placeholder="Nombre del titular" />
        <input id="plate-input" name="matricula" type="text" />
        <button id="save-btn" type="submit">Guardar reserva</button>
      </form>
    `;
    const snapshot = parseHtmlToSnapshot(html);
    const extractor = new AgenticExtractor();
    const selectors = await extractor.identifyFormSelectors(snapshot, "add_reservation");
    assert.equal(selectors.fieldGuestName, "#guest-input");
    assert.equal(selectors.fieldLicensePlate, "#plate-input");
    assert.equal(selectors.submitReservationButton, "#save-btn");
  });

  it("TtlCache expires entries and Mutex serializes concurrent tasks", async () => {
    const cache = new TtlCache<string>(30);
    cache.set("k", "val");
    assert.equal(cache.get("k"), "val");
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(cache.get("k"), undefined);

    const mutex = new Mutex();
    const events: string[] = [];
    await Promise.all([
      mutex.runExclusive(async () => {
        events.push("start-1");
        await new Promise((r) => setTimeout(r, 20));
        events.push("end-1");
      }),
      mutex.runExclusive(async () => {
        events.push("start-2");
        events.push("end-2");
      }),
    ]);
    assert.deepEqual(events, ["start-1", "end-1", "start-2", "end-2"]);
  });
});
