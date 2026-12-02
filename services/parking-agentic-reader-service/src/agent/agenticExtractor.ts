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

const SECRET_KV_REGEX =
  /\b(password|passwd|pwd|secret|token|api[_-]?key|apikey|authorization|clave|contrase[nñ]a)(\s*[:=]\s*)([^\s,;'"&]+)/gi;
const BEARER_REGEX = /\bbearer\s+[A-Za-z0-9\-._~+/]+=*/gi;
const URL_CREDS_REGEX = /\b(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi;
const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PLATE_CONTEXT_REGEX =
  /\b(matr[ií]cula(?:s)?|license[\s_-]*plate|plate|veh[ií]culo)\b(\s*[:=]\s*|\s+)([A-Za-z0-9]{2,4}[\s-]?[A-Za-z0-9]{2,5})\b/gi;
const PLATE_PATTERNS: RegExp[] = [
  /\b\d{4}[\s-][A-Z]{3}\b/g,
  /\b\d{4}[A-Za-z]{3}\b/g,
  /\b[A-Z]{3}\d{3,4}\b/g,
  /\b[A-Z]{1,2}[\s-]\d{4}[\s-][A-Z]{1,2}\b/g,
  /\b[A-Z]{2}\d{3}[A-Z]{2}\b/g,
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isPlaceholderValue(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    !normalized ||
    normalized === "-" ||
    normalized === "—" ||
    normalized === "n/a" ||
    normalized === "none" ||
    /^\[(?:plate|email|person|redacted_secret)(?:_\d+)?\]$/i.test(normalized)
  );
}

class PiiTokenizer {
  private readonly plateMap = new Map<string, string>();
  private readonly emailMap = new Map<string, string>();
  private readonly personMap = new Map<string, string>();
  private readonly personOriginals = new Map<string, string>();

  getPlateToken(rawPlate: string): string {
    const key = rawPlate.trim().toUpperCase();
    const existing = this.plateMap.get(key);
    if (existing) return existing;
    const token = `[PLATE_${this.plateMap.size + 1}]`;
    this.plateMap.set(key, token);
    return token;
  }

  getEmailToken(rawEmail: string): string {
    const key = rawEmail.trim().toLowerCase();
    const existing = this.emailMap.get(key);
    if (existing) return existing;
    const token = `[EMAIL_${this.emailMap.size + 1}]`;
    this.emailMap.set(key, token);
    return token;
  }

  getPersonToken(rawName: string): string {
    const cleaned = rawName.trim().replace(/\s+/g, " ");
    const key = cleaned.toLowerCase();
    const existing = this.personMap.get(key);
    if (existing) return existing;
    const token = `[PERSON_${this.personMap.size + 1}]`;
    this.personMap.set(key, token);
    this.personOriginals.set(cleaned, token);
    return token;
  }

  scrubText(text: string): string {
    if (!text) return text;

    let out = text
      .replace(URL_CREDS_REGEX, "$1[REDACTED_SECRET]@")
      .replace(BEARER_REGEX, "Bearer [REDACTED_SECRET]")
      .replace(SECRET_KV_REGEX, "$1$2[REDACTED_SECRET]")
      .replace(EMAIL_REGEX, (match) => this.getEmailToken(match))
      .replace(PLATE_CONTEXT_REGEX, (full, label: string, sep: string, candidate: string) => {
        if (!/\d/.test(candidate) || /^\[/.test(candidate)) {
          return full;
        }
        return `${label}${sep}${this.getPlateToken(candidate)}`;
      });

    for (const pattern of PLATE_PATTERNS) {
      out = out.replace(pattern, (match) => this.getPlateToken(match));
    }

    if (this.personOriginals.size > 0) {
      const entries = Array.from(this.personOriginals.entries()).sort(
        (a, b) => b[0].length - a[0].length
      );
      for (const [original, token] of entries) {
        const pattern = new RegExp(
          `(?<![\\p{L}\\p{N}])${escapeRegExp(original).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`,
          "giu"
        );
        out = out.replace(pattern, token);
      }
    }

    return out;
  }
}

/**
 * Scrubs license plates, email addresses, and credential-like strings from free text
 * using deterministic placeholders ([PLATE_1], [EMAIL_1], [REDACTED_SECRET]).
 */
export function scrubPiiText(text: string): string {
  const tokenizer = new PiiTokenizer();
  return tokenizer.scrubText(text);
}

/**
 * Returns a deep-sanitized copy of a DomSnapshot safe for transmission to external LLMs.
 * Tokenizes person names in Titular/Nombre columns, license plates, emails, and credentials.
 */
export function sanitizeSnapshotForLlm(snapshot: DomSnapshot): DomSnapshot {
  const tokenizer = new PiiTokenizer();

  const tables: DomTableSnapshot[] = snapshot.tables.map((table) => {
    const personCols = new Set<number>();
    const plateCols = new Set<number>();

    table.headers.forEach((header, idx) => {
      const lower = header.toLowerCase();
      if (/titular|nombre|name|guest|visitor|invitado|empleado|employee|host|anfitri/.test(lower)) {
        personCols.add(idx);
      }
      if (/matr|plate|veh[ií]cul/.test(lower)) {
        plateCols.add(idx);
      }
    });

    const rows = table.rows.map((row) =>
      row.map((cell, idx) => {
        if (personCols.has(idx)) {
          const scrubbed = tokenizer.scrubText(cell).trim();
          if (isPlaceholderValue(scrubbed)) {
            return scrubbed || cell;
          }
          return tokenizer.getPersonToken(scrubbed);
        }

        if (plateCols.has(idx)) {
          const scrubbed = tokenizer.scrubText(cell);
          return scrubbed
            .split(/([,;]+)/)
            .map((part) => {
              if (!part || /^[,;]+$/.test(part)) return part;
              const trimmed = part.trim();
              if (isPlaceholderValue(trimmed)) return part;
              if (/^[A-Za-z0-9-]{4,12}$/.test(trimmed) && /\d/.test(trimmed)) {
                return part.replace(trimmed, tokenizer.getPlateToken(trimmed));
              }
              return part;
            })
            .join("");
        }

        return tokenizer.scrubText(cell);
      })
    );

    return {
      id: table.id,
      headers: table.headers.map((h) => tokenizer.scrubText(h)),
      rows,
    };
  });

  const controls: DomControlSnapshot[] = snapshot.controls.map((ctrl) => ({
    ...ctrl,
    text: ctrl.text !== undefined ? tokenizer.scrubText(ctrl.text) : undefined,
    placeholder:
      ctrl.placeholder !== undefined ? tokenizer.scrubText(ctrl.placeholder) : undefined,
    ariaLabel:
      ctrl.ariaLabel !== undefined ? tokenizer.scrubText(ctrl.ariaLabel) : undefined,
    selectorHint: tokenizer.scrubText(ctrl.selectorHint),
  }));

  return {
    url: tokenizer.scrubText(snapshot.url),
    title: tokenizer.scrubText(snapshot.title),
    headings: snapshot.headings.map((h) => tokenizer.scrubText(h)),
    tables,
    controls,
    textExcerpt: tokenizer.scrubText(snapshot.textExcerpt),
  };
}

/**
 * Captures a compact, sanitized DOM/accessibility snapshot from a live Playwright page.
 * Password values and sensitive tokens are never included.
 */
export async function captureDomSnapshot(page: Page): Promise<DomSnapshot> {
  const rawSnapshot = await page.evaluate(() => {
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
        const isSensitiveInput =
          type === "password" ||
          type === "hidden" ||
          (el.getAttribute("autocomplete") ?? "").toLowerCase().includes("password");
        const name = el.getAttribute("name") || undefined;
        const id = el.id || undefined;
        const placeholder = isSensitiveInput
          ? undefined
          : el.getAttribute("placeholder") || undefined;
        const ariaLabel = isSensitiveInput
          ? undefined
          : el.getAttribute("aria-label") || undefined;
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
        .querySelectorAll(
          "script, style, svg, noscript, input[type='password'], input[type='hidden']"
        )
        .forEach((n) => n.remove());
      clone.querySelectorAll("input, textarea, select").forEach((el) => {
        el.removeAttribute("value");
        if ("value" in el) {
          (el as HTMLInputElement).value = "";
        }
      });
    }
    const textExcerpt = (clone?.innerText ?? "")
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

  const tokenizer = new PiiTokenizer();
  return {
    ...rawSnapshot,
    url: tokenizer.scrubText(rawSnapshot.url),
    controls: rawSnapshot.controls.map((ctrl) => ({
      ...ctrl,
      text: ctrl.text !== undefined ? tokenizer.scrubText(ctrl.text) : undefined,
      placeholder:
        ctrl.placeholder !== undefined ? tokenizer.scrubText(ctrl.placeholder) : undefined,
      ariaLabel:
        ctrl.ariaLabel !== undefined ? tokenizer.scrubText(ctrl.ariaLabel) : undefined,
      selectorHint: tokenizer.scrubText(ctrl.selectorHint),
    })),
    textExcerpt: tokenizer.scrubText(rawSnapshot.textExcerpt),
  };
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
    const sanitized = sanitizeSnapshotForLlm(snapshot);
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
        url: sanitized.url,
        title: sanitized.title,
        headings: sanitized.headings,
        tables: sanitized.tables,
        textExcerpt: sanitized.textExcerpt.slice(0, 2500),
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
    const sanitized = sanitizeSnapshotForLlm(snapshot);
    const prompt = [
      `Identify Playwright CSS selectors from the controls list for intent '${intent}'.`,
      "Return ONLY JSON with any matching keys from: loginUsername, loginPassword, loginSubmit, addReservationButton, fieldGuestName, fieldStartTime, fieldEndTime, fieldLicensePlate, fieldSlotCode, fieldNotes, submitReservationButton, cancelReservationButton.",
      `Controls: ${JSON.stringify(sanitized.controls)}`,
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
