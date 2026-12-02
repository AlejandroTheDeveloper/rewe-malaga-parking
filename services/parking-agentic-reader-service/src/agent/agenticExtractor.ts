import type { Page } from "playwright-core";
import type { SiteProfile, SiteSelectors } from "../sites/types.js";
import type { ScrapedPass, ScrapedReservation } from "./slotBuilder.js";

export interface DomTableSnapshot {
  id?: string;
  headers: string[];
  rows: string[][];
}

export interface DomControlSnapshot {
  tag: string;
  type?: string;
  name?: string;
  id?: string;
  text?: string;
  placeholder?: string;
  ariaLabel?: string;
  selectorHint: string;
}

export interface DomSnapshot {
  url: string;
  title: string;
  headings: string[];
  tables: DomTableSnapshot[];
  controls: DomControlSnapshot[];
  textExcerpt: string;
}

export interface AgenticExtractionResult {
  source: "gemini" | "heuristic";
  passes: ScrapedPass[];
  reservations: ScrapedReservation[];
  explicitCounts?: {
    totalSlots?: number;
    occupiedSlots?: number;
    reservedSlots?: number;
    availableSlots?: number;
  };
  suggestedSelectors?: Partial<SiteSelectors>;
}

/**
 * Captures a compact, sanitized DOM/accessibility snapshot from a live Playwright page.
 * Password values and sensitive tokens are never included.
 */
export async function captureDomSnapshot(page: Page): Promise<DomSnapshot> {
  return page.evaluate(() => {
    const headings = Array.from(
      document.querySelectorAll("h1, h2, h3, h4, [role='heading']")
    )
      .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 20);

    const tables: DomTableSnapshot[] = Array.from(document.querySelectorAll("table"))
      .slice(0, 6)
      .map((table) => {
        const headers = Array.from(table.querySelectorAll("thead th, tr:first-child th"))
          .map((th) => (th.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80))
          .filter(Boolean);

        const bodyRows = Array.from(table.querySelectorAll("tbody tr")).slice(0, 60);
        const rows = bodyRows
          .map((tr) =>
            Array.from(tr.querySelectorAll("td")).map((td) =>
              (td.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 100)
            )
          )
          .filter((cells) => cells.length > 0);

        return {
          id: table.id || undefined,
          headers,
          rows,
        };
      });

    const controls: DomControlSnapshot[] = Array.from(
      document.querySelectorAll("input, select, textarea, button, a[role='tab'], [data-tab]")
    )
      .slice(0, 60)
      .map((el) => {
        const tag = el.tagName.toLowerCase();
        const inputEl = el as HTMLInputElement;
        const type = tag === "input" ? inputEl.type || "text" : undefined;
        const name = el.getAttribute("name") || undefined;
        const id = el.id || undefined;
        const placeholder = el.getAttribute("placeholder") || undefined;
        const ariaLabel = el.getAttribute("aria-label") || undefined;
        const text =
          tag === "button" || tag === "a"
            ? (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80)
            : undefined;

        let selectorHint = tag;
        if (id) selectorHint = `#${id}`;
        else if (name) selectorHint = `${tag}[name="${name}"]`;
        else if (el.getAttribute("data-testid"))
          selectorHint = `[data-testid="${el.getAttribute("data-testid")}"]`;
        else if (text) selectorHint = `${tag}:has-text("${text}")`;

        return {
          tag,
          type,
          name,
          id,
          text,
          placeholder,
          ariaLabel,
          selectorHint,
        };
      });

    const clone = document.body?.cloneNode(true) as HTMLElement | undefined;
    if (clone) {
      clone
        .querySelectorAll("script, style, svg, noscript, input[type='password']")
        .forEach((n) => n.remove());
    }
    const textExcerpt = (clone?.innerText ?? document.body?.innerText ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 4000);

    return {
      url: window.location.href,
      title: document.title,
      headings,
      tables,
      controls,
      textExcerpt,
    };
  });
}

/**
 * Lightweight HTML-to-DomSnapshot parser for offline/unit-test extraction
 * without launching a browser.
 */
export function parseHtmlToSnapshot(html: string, url = "about:blank"): DomSnapshot {
  const stripTags = (s: string): string =>
    s
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/\s+/g, " ")
      .trim();

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : "";

  const headings: string[] = [];
  for (const m of html.matchAll(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi)) {
    const text = stripTags(m[1]);
    if (text) headings.push(text);
  }

  const tables: DomTableSnapshot[] = [];
  for (const tm of html.matchAll(/<table([^>]*)>([\s\S]*?)<\/table>/gi)) {
    const attrs = tm[1];
    const body = tm[2];
    const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
    const headers: string[] = [];
    for (const th of body.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)) {
      headers.push(stripTags(th[1]));
    }
    const rows: string[][] = [];
    for (const tr of body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells: string[] = [];
      for (const td of tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)) {
        cells.push(stripTags(td[1]));
      }
      if (cells.length > 0) rows.push(cells);
    }
    tables.push({ id: idMatch?.[1], headers, rows });
  }

  const controls: DomControlSnapshot[] = [];
  for (const cm of html.matchAll(
    /<(input|select|textarea|button)\b([^>]*)>([\s\S]*?)<\/\1>|<(input)\b([^>]*)\/?>/gi
  )) {
    const tag = (cm[1] || cm[4] || "input").toLowerCase();
    const attrs = cm[2] || cm[5] || "";
    const inner = cm[3] ? stripTags(cm[3]) : undefined;
    const attr = (name: string): string | undefined => {
      const m = attrs.match(new RegExp(`\\b${name}=["']([^"']+)["']`, "i"));
      return m?.[1];
    };
    const id = attr("id");
    const name = attr("name");
    const testId = attr("data-testid");
    const type = attr("type");
    const placeholder = attr("placeholder");
    const ariaLabel = attr("aria-label");

    let selectorHint = tag;
    if (id) selectorHint = `#${id}`;
    else if (name) selectorHint = `${tag}[name="${name}"]`;
    else if (testId) selectorHint = `[data-testid="${testId}"]`;
    else if (inner) selectorHint = `${tag}:has-text("${inner}")`;

    controls.push({
      tag,
      type,
      name,
      id,
      text: inner,
      placeholder,
      ariaLabel,
      selectorHint,
    });
  }

  return {
    url,
    title,
    headings,
    tables,
    controls,
    textExcerpt: stripTags(html).slice(0, 4000),
  };
}

export class AgenticExtractor {
  private readonly geminiApiKey?: string;
  private readonly geminiModel: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxAttempts: number;

  constructor(options?: {
    geminiApiKey?: string;
    geminiModel?: string;
    fetchImpl?: typeof fetch;
    maxAttempts?: number;
  }) {
    this.geminiApiKey = options?.geminiApiKey?.trim() || undefined;
    this.geminiModel = options?.geminiModel?.trim() || "gemini-2.5-flash";
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.maxAttempts = Math.max(1, options?.maxAttempts ?? 2);
  }

  isLlmEnabled(): boolean {
    return Boolean(this.geminiApiKey);
  }

  async extractParkingData(
    snapshot: DomSnapshot,
    site: SiteProfile
  ): Promise<AgenticExtractionResult> {
    if (this.geminiApiKey) {
      for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
        try {
          const llmResult = await this.callGeminiExtraction(snapshot, site, attempt);
          if (llmResult) {
            return llmResult;
          }
        } catch {
          // Bounded retry loop; falls through to heuristic fallback after maxAttempts
        }
      }
    }

    return this.extractHeuristic(snapshot);
  }

  async identifyFormSelectors(
    snapshot: DomSnapshot,
    intent: "login" | "add_reservation" | "cancel_reservation"
  ): Promise<Partial<SiteSelectors>> {
    if (this.geminiApiKey) {
      try {
        const llmSelectors = await this.callGeminiSelectors(snapshot, intent);
        if (llmSelectors && Object.keys(llmSelectors).length > 0) {
          return llmSelectors;
        }
      } catch {
        // Fallback to heuristic selector matching
      }
    }

    return this.heuristicSelectors(snapshot, intent);
  }

  private async callGeminiExtraction(
    snapshot: DomSnapshot,
    site: SiteProfile,
    attempt: number
  ): Promise<AgenticExtractionResult | null> {
    const prompt = [
      "You are a parking portal extraction agent. Extract structured parking occupancy data from the sanitized DOM snapshot.",
      `Site: ${site.name} (id: ${site.id}, tenant: ${site.tenant}, totalSlots: ${site.totalSlots})`,
      site.aiHints ? `Hints: ${site.aiHints}` : "",
      attempt > 1
        ? "Previous response was invalid JSON or incomplete. Return ONLY valid JSON matching the schema."
        : "",
      "Return JSON with shape:",
      JSON.stringify({
        explicitCounts: {
          totalSlots: "number | null",
          occupiedSlots: "number | null",
          reservedSlots: "number | null",
          availableSlots: "number | null",
        },
        passes: [
          {
            nombre: "string",
            estadoPresencia: "Presente | Indefinido",
            numeroPlaza: "string | null",
            matriculas: ["string"],
          },
        ],
        reservations: [
          {
            localizador: "string",
            titular: "string",
            plazaAsignada: "string | null",
            matriculas: ["string"],
            status: "confirmed | cancelled | expired",
          },
        ],
      }),
      "Snapshot:",
      JSON.stringify({
        url: snapshot.url,
        title: snapshot.title,
        headings: snapshot.headings,
        tables: snapshot.tables,
        textExcerpt: snapshot.textExcerpt.slice(0, 2500),
      }),
    ]
      .filter(Boolean)
      .join("\n");

    const parsed = await this.generateJson(prompt);
    if (!parsed || typeof parsed !== "object") return null;

    const record = parsed as Record<string, unknown>;
    const rawPasses = Array.isArray(record.passes) ? record.passes : [];
    const rawReservations = Array.isArray(record.reservations)
      ? record.reservations
      : [];

    const passes: ScrapedPass[] = rawPasses
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
      .map((p) => ({
        nombre: String(p.nombre ?? "Employee"),
        estadoPresencia:
          String(p.estadoPresencia ?? "").toLowerCase().includes("present") ||
          String(p.estadoPresencia ?? "").toLowerCase().includes("ocup")
            ? "Presente"
            : "Indefinido",
        numeroPlaza: p.numeroPlaza ? String(p.numeroPlaza) : undefined,
        matriculas: Array.isArray(p.matriculas)
          ? p.matriculas.map((m) => String(m)).filter(Boolean)
          : [],
      }));

    const reservations: ScrapedReservation[] = rawReservations
      .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
      .map((r) => ({
        localizador: String(r.localizador ?? `EXT-${Math.random().toString(36).slice(2, 6).toUpperCase()}`),
        titular: String(r.titular ?? "Guest"),
        plazaAsignada: r.plazaAsignada ? String(r.plazaAsignada) : undefined,
        matriculas: Array.isArray(r.matriculas)
          ? r.matriculas.map((m) => String(m)).filter(Boolean)
          : [],
        status:
          r.status === "cancelled" || r.status === "expired"
            ? r.status
            : "confirmed",
      }));

    const rawCounts =
      record.explicitCounts && typeof record.explicitCounts === "object"
        ? (record.explicitCounts as Record<string, unknown>)
        : undefined;

    const toNum = (v: unknown): number | undefined =>
      typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

    return {
      source: "gemini",
      passes,
      reservations,
      explicitCounts: rawCounts
        ? {
            totalSlots: toNum(rawCounts.totalSlots),
            occupiedSlots: toNum(rawCounts.occupiedSlots),
            reservedSlots: toNum(rawCounts.reservedSlots),
            availableSlots: toNum(rawCounts.availableSlots),
          }
        : undefined,
    };
  }

  private async callGeminiSelectors(
    snapshot: DomSnapshot,
    intent: "login" | "add_reservation" | "cancel_reservation"
  ): Promise<Partial<SiteSelectors> | null> {
    const prompt = [
      `Identify Playwright CSS selectors from the controls list for intent '${intent}'.`,
      "Return ONLY JSON with any matching keys from: loginUsername, loginPassword, loginSubmit, addReservationButton, fieldGuestName, fieldStartTime, fieldEndTime, fieldLicensePlate, fieldSlotCode, fieldNotes, submitReservationButton, cancelReservationButton.",
      `Controls: ${JSON.stringify(snapshot.controls)}`,
    ].join("\n");

    const parsed = await this.generateJson(prompt);
    if (!parsed || typeof parsed !== "object") return null;

    const result: Partial<SiteSelectors> = {};
    const allowedKeys: Array<keyof SiteSelectors> = [
      "loginUsername",
      "loginPassword",
      "loginSubmit",
      "addReservationButton",
      "fieldGuestName",
      "fieldStartTime",
      "fieldEndTime",
      "fieldLicensePlate",
      "fieldSlotCode",
      "fieldNotes",
      "submitReservationButton",
      "cancelReservationButton",
    ];
    const obj = parsed as Record<string, unknown>;
    for (const key of allowedKeys) {
      if (typeof obj[key] === "string" && obj[key].trim().length > 0) {
        result[key] = obj[key].trim();
      }
    }
    return result;
  }

  private async generateJson(prompt: string): Promise<unknown> {
    if (!this.geminiApiKey) return null;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.geminiModel
    )}:generateContent?key=${encodeURIComponent(this.geminiApiKey)}`;

    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
        },
      }),
    });

    if (!response.ok) {
      throw new Error(`Gemini API error ${response.status}`);
    }

    const payload = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };

    const text = payload.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return null;
    return JSON.parse(text);
  }

  extractHeuristic(snapshot: DomSnapshot): AgenticExtractionResult {
    const passes: ScrapedPass[] = [];
    const reservations: ScrapedReservation[] = [];

    for (const table of snapshot.tables) {
      const headerText = table.headers.join(" ").toLowerCase();
      const looksLikePasses =
        headerText.includes("presencia") ||
        headerText.includes("pase") ||
        headerText.includes("employee") ||
        headerText.includes("empleado");
      const looksLikeReservations =
        headerText.includes("localizador") ||
        headerText.includes("titular") ||
        headerText.includes("guest") ||
        headerText.includes("reserva");

      if (looksLikeReservations) {
        const idxLoc = findHeaderIndex(table.headers, ["localizador", "code", "id"]);
        const idxGuest = findHeaderIndex(table.headers, ["titular", "guest", "nombre"]);
        const idxSlot = findHeaderIndex(table.headers, ["plaza", "slot"]);
        const idxPlate = findHeaderIndex(table.headers, ["matr", "plate"]);
        const idxStatus = findHeaderIndex(table.headers, ["estado", "status"]);

        for (const row of table.rows) {
          const localizador = row[idxLoc >= 0 ? idxLoc : 0] || "";
          const titular = row[idxGuest >= 0 ? idxGuest : 1] || "";
          if (!localizador && !titular) continue;
          const rawStatus = (idxStatus >= 0 ? row[idxStatus] : "").toLowerCase();
          if (rawStatus.includes("cancel") || rawStatus.includes("caduc")) continue;

          reservations.push({
            localizador: localizador || `RES-${reservations.length + 1}`,
            titular: titular || "Visitor",
            plazaAsignada: idxSlot >= 0 ? row[idxSlot] || undefined : undefined,
            matriculas:
              idxPlate >= 0 && row[idxPlate]
                ? row[idxPlate].split(/[,;\s]+/).filter(Boolean)
                : [],
            status: "confirmed",
          });
        }
        continue;
      }

      if (looksLikePasses || table.rows.some((r) => r.some((c) => /presente|indefinido|occupied|available/i.test(c)))) {
        const idxName = findHeaderIndex(table.headers, ["nombre", "name", "empleado"]);
        const idxPresence = findHeaderIndex(table.headers, ["presencia", "estado", "status"]);
        const idxSlot = findHeaderIndex(table.headers, ["plaza", "slot"]);
        const idxPlate = findHeaderIndex(table.headers, ["matr", "plate"]);

        for (const row of table.rows) {
          const rowText = row.join(" ").toLowerCase();
          const statusCell = (idxPresence >= 0 ? row[idxPresence] : rowText).toLowerCase();
          const isPresent =
            statusCell.includes("presente") ||
            statusCell.includes("occupied") ||
            statusCell.includes("ocupad");

          passes.push({
            nombre: row[idxName >= 0 ? idxName : 0] || `User-${passes.length + 1}`,
            estadoPresencia: isPresent ? "Presente" : "Indefinido",
            numeroPlaza: idxSlot >= 0 ? row[idxSlot] || undefined : undefined,
            matriculas:
              idxPlate >= 0 && row[idxPlate]
                ? row[idxPlate].split(/[,;\s]+/).filter(Boolean)
                : [],
          });
        }
      }
    }

    const explicitCounts = parseCountsFromText(snapshot.textExcerpt);

    return {
      source: "heuristic",
      passes,
      reservations,
      explicitCounts,
    };
  }

  private heuristicSelectors(
    snapshot: DomSnapshot,
    intent: "login" | "add_reservation" | "cancel_reservation"
  ): Partial<SiteSelectors> {
    const findControl = (patterns: RegExp[]): string | undefined => {
      for (const ctrl of snapshot.controls) {
        const haystack = [
          ctrl.name,
          ctrl.id,
          ctrl.text,
          ctrl.placeholder,
          ctrl.ariaLabel,
          ctrl.type,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (patterns.some((re) => re.test(haystack))) {
          return ctrl.selectorHint;
        }
      }
      return undefined;
    };

    if (intent === "login") {
      return {
        loginUsername: findControl([/user|email|correo|usuario/]),
        loginPassword: findControl([/pass|clave|contraseña/]),
        loginSubmit: findControl([/entrar|login|sign in|iniciar|submit/]),
      };
    }

    if (intent === "cancel_reservation") {
      return {
        cancelReservationButton: findControl([/eliminar|cancel|borrar|delete/]),
      };
    }

    return {
      addReservationButton: findControl([/añadir reserva|nueva reserva|add reservation|new booking/]),
      fieldGuestName: findControl([/titular|guest|visitor|invitado|nombre/]),
      fieldStartTime: findControl([/inicio|start/]),
      fieldEndTime: findControl([/fin|end/]),
      fieldLicensePlate: findControl([/matr|plate/]),
      fieldSlotCode: findControl([/plaza|slot/]),
      fieldNotes: findControl([/observ|note|coment/]),
      submitReservationButton: findControl([/guardar|confirm|reservar|save|submit/]),
    };
  }
}

function findHeaderIndex(headers: string[], candidates: string[]): number {
  const lower = headers.map((h) => h.toLowerCase());
  return lower.findIndex((h) => candidates.some((c) => h.includes(c)));
}

function parseCountsFromText(text: string): AgenticExtractionResult["explicitCounts"] | undefined {
  const totalMatch = text.match(/(?:total(?:\s+plazas|\s+slots)?|capacidad)\s*[:\-]?\s*(\d+)/i);
  const occupiedMatch = text.match(/(?:ocupad[oa]s?|occupied|presentes?)\s*[:\-]?\s*(\d+)/i);
  const reservedMatch = text.match(/(?:reservad[oa]s?|reserved)\s*[:\-]?\s*(\d+)/i);
  const availableMatch = text.match(/(?:disponibles?|libres?|available)\s*[:\-]?\s*(\d+)/i);

  if (!totalMatch && !occupiedMatch && !reservedMatch && !availableMatch) {
    return undefined;
  }

  return {
    totalSlots: totalMatch ? Number.parseInt(totalMatch[1], 10) : undefined,
    occupiedSlots: occupiedMatch ? Number.parseInt(occupiedMatch[1], 10) : undefined,
    reservedSlots: reservedMatch ? Number.parseInt(reservedMatch[1], 10) : undefined,
    availableSlots: availableMatch ? Number.parseInt(availableMatch[1], 10) : undefined,
  };
}
