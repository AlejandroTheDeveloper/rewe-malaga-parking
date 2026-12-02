import type { Page } from "playwright-core";
import type { SiteProfile } from "../sites/types.js";
import {
  ApiError,
  type CreateReservationRequest,
  type EquinsaPass,
  type ParkingSlot,
  type ParkingStatus,
  type PresenceState,
} from "../types.js";
import { AgenticExtractor, captureDomSnapshot } from "./agenticExtractor.js";
import type { AuthenticatedSessionContext } from "./browserManager.js";
import {
  buildSlotsAndStatus,
  type ScrapedPass,
  type ScrapedReservation,
} from "./slotBuilder.js";

export interface PortalScrapeMeta {
  totalPasses: number;
  accessesToday: number;
  incidentsToday: number;
  tenant: string;
}

export interface PortalScrapeResult {
  status: ParkingStatus;
  slots: ParkingSlot[];
  passes: ScrapedPass[];
  reservations: ScrapedReservation[];
  meta: PortalScrapeMeta;
  extractionMethod: "equinsa-api" | "deterministic" | "gemini" | "heuristic";
}

export interface CreatedPortalReservation {
  localizador: string;
  slotCode: string;
  idPas?: number;
  idResList?: number[];
}

interface EquinsaStatsResponse {
  empresa_inquilina?: {
    id_empinq?: number;
    nom?: string;
    platot?: number;
    reshordurmax?: number;
    resmaxporpas?: number;
  };
  numero_total_pases?: number;
  total_plazas_ocupadas?: number;
  total_reservas_hoy?: number;
  total_reservas_usadas_hoy?: number;
  numero_accesos_hoy?: number;
  numero_incidencias_hoy?: number;
}

interface EquinsaPassRow {
  id_pas?: number;
  nom?: string | null;
  ape?: string | null;
  nomape?: string | null;
  corele?: string | null;
  id_tippas?: number | null;
  id_estpre?: number | null;
  ultmov?: string | null;
  inival?: string | null;
  finval?: string | null;
  numpla?: string | null;
  lismat?: string | null;
  obs?: string | null;
}

interface EquinsaResRow {
  id_res?: number;
  loc?: string | null;
  id_pas?: number | null;
  id_zon?: number | null;
  fechorini?: string | null;
  fechorfin?: string | null;
  obs?: string | null;
  plaasi?: string | null;
  id_estres?: number | null;
  fechoruso?: string | null;
  lismat?: string | null;
}

interface EquinsaTableResponse<T> {
  definicionCampos?: Record<
    string,
    { dominio_valores?: Record<string, string> }
  >;
  filas?: T[];
  totalFilasDisponibles?: number;
}

interface EquinsaInsertResponse {
  campo_id?: string;
  id_registro_insertado?: number | string;
  id_res?: number | string;
  id_pas?: number | string;
  codigo_error?: string;
  error?: string;
  mensaje?: string;
  [key: string]: unknown;
}

export function toNumericId(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

export function parseInsertedId(data: unknown): number | undefined {
  if (!data || typeof data !== "object") return undefined;
  const obj = data as Record<string, unknown>;
  const candidates: unknown[] = [
    obj.id_registro_insertado,
    obj.id_res,
    obj.id_pas,
  ];
  if (typeof obj.campo_id === "string" && obj.campo_id) {
    candidates.push(obj[obj.campo_id]);
  }
  for (const c of candidates) {
    const parsed = toNumericId(c);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

export const EQUINSA_RESERVATION_ERROR_CODES: Record<
  string,
  { message: string; statusCode?: number; code?: string }
> = {
  d2e2: {
    message: "Pass is not reservation-enabled (id_tippas must allow reservations)",
  },
  c193: {
    message: "No parking spots available for the requested window",
    statusCode: 409,
    code: "PARKING_FULL",
  },
  f0bc: { message: "Invalid reservation date/time parameters" },
  a269: { message: "Invalid reservation start date/time (fechorini)" },
  c1ac: { message: "Invalid reservation end date/time (fechorfin)" },
  ba5a: { message: "Invalid parking zone (id_zon)" },
  bdd3: {
    message: "Overlapping reservation already exists for this pass/window",
    statusCode: 409,
    code: "RESERVATION_OVERLAP",
  },
  db43: { message: "Maximum active reservations per pass exceeded (resmaxporpas)" },
  add9: { message: "Reservation violates minimum advance notice (reshorantmin)" },
  "5b0c": { message: "Reservation exceeds maximum advance days (resdiaantmax)" },
  ff7: { message: "Reservation exceeds maximum duration per booking (reshordurmax)" },
  df03: { message: "Requested slot is unavailable or invalid (plaasi)" },
  "4c97": { message: "Requested slot is already assigned/occupied (plaasi)" },
  "8e1c": { message: "Zone or tenant reservation limit reached" },
  "6341": { message: "Pass validity window does not cover reservation period" },
  "5161": { message: "Pass is blocked or inactive" },
  "4e69": { message: "Tenant reservation operation not permitted" },
};

export interface EquinsaDateSegment {
  fechorini: string;
  fechorfin: string;
}

const TEMP_PASS_OBS_PREFIX = "[REWE-ParkingTA]";
const DAY_MS = 24 * 60 * 60 * 1000;

function mapPresenceCode(code: number | null | undefined): PresenceState {
  switch (code) {
    case 3:
      return "Presente";
    case 2:
      return "En paso";
    case 1:
      return "Ausente";
    default:
      return "Indefinido";
  }
}

export function parsePlates(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,;\n]+/)
    .map((s) => s.trim().toUpperCase())
    .filter((s) => s.length > 0 && s !== "-");
}

export function splitGuestName(guestName: string): { nom: string; ape: string } {
  const parts = guestName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { nom: "Visitor", ape: "-" };
  if (parts.length === 1) return { nom: parts[0], ape: "-" };
  return {
    nom: parts[0],
    ape: parts.slice(1).join(" "),
  };
}

export function formatEquinsaDateTime(
  date: Date,
  timeZone = "Europe/Madrid",
  fixedSeconds?: "00" | "59"
): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  const seconds = fixedSeconds ?? get("second");
  return `${get("year")}-${get("month")}-${get("day")} ${hour}:${get(
    "minute"
  )}:${seconds}`;
}

/**
 * Splits a booking window into Equinsa-compatible segments <= maxHoursPerSegment (default 24h)
 * with fechorini seconds ":00" and fechorfin seconds ":59", capped at maxSegments (default 14).
 */
export function splitIntoEquinsaSegments(
  startIso: string,
  endIso: string,
  options?: {
    nowMs?: number;
    maxHoursPerSegment?: number;
    maxSegments?: number;
    timeZone?: string;
  }
): EquinsaDateSegment[] {
  const startParsed = Date.parse(startIso);
  const endParsed = Date.parse(endIso);
  if (Number.isNaN(startParsed) || Number.isNaN(endParsed) || endParsed <= startParsed) {
    throw new ApiError(400, "INVALID_TIME_WINDOW", "endTime must be after startTime");
  }

  const nowMs = options?.nowMs ?? Date.now();
  const maxHours = Math.max(1, options?.maxHoursPerSegment ?? 24);
  // Reserve 1 minute margin so setting :00 start and :59 end stays strictly <= 23h59m59s
  const maxSegMs = (maxHours * 60 - 1) * 60 * 1000;
  const maxSegments = Math.max(1, options?.maxSegments ?? 14);
  const tz = options?.timeZone ?? "Europe/Madrid";

  // Clamp start >= next minute :00 when start is in the past and end is in the future
  let effectiveStart = startParsed;
  if (effectiveStart < nowMs && endParsed > nowMs + 65_000) {
    effectiveStart = Math.ceil((nowMs + 5000) / 60_000) * 60_000;
  }

  if (endParsed - effectiveStart <= maxSegMs) {
    return [
      {
        fechorini: formatEquinsaDateTime(new Date(effectiveStart), tz, "00"),
        fechorfin: formatEquinsaDateTime(new Date(endParsed), tz, "59"),
      },
    ];
  }

  const segments: EquinsaDateSegment[] = [];
  let cursor = effectiveStart;

  while (cursor < endParsed && segments.length < maxSegments) {
    const segEnd = Math.min(endParsed, cursor + maxSegMs);
    const startStr = formatEquinsaDateTime(new Date(cursor), tz, "00");
    let endStr = formatEquinsaDateTime(new Date(segEnd), tz, "59");

    // If crossing midnight and not the final chunk, align end to 23:59:59 of cursor day
    // so multi-day visitor passes map cleanly to calendar days
    const startDay = startStr.slice(0, 10);
    const endDay = endStr.slice(0, 10);
    if (segEnd < endParsed && endDay !== startDay) {
      endStr = `${startDay} 23:59:59`;
      const nextDayStart = findNextLocalMidnightMs(cursor, tz);
      segments.push({ fechorini: startStr, fechorfin: endStr });
      cursor = Math.max(cursor + 60_000, nextDayStart);
      continue;
    }

    segments.push({ fechorini: startStr, fechorfin: endStr });
    cursor = segEnd + 60_000;
  }

  return segments;
}

function findNextLocalMidnightMs(fromMs: number, timeZone: string): number {
  const startDay = formatEquinsaDateTime(new Date(fromMs), timeZone).slice(0, 10);
  // Step in 1-hour increments up to 26h to locate the day boundary, then refine to minute/second
  let t = fromMs;
  for (let h = 1; h <= 26; h++) {
    const candidate = fromMs + h * 3600 * 1000;
    const day = formatEquinsaDateTime(new Date(candidate), timeZone).slice(0, 10);
    if (day !== startDay) {
      t = candidate;
      break;
    }
  }
  const timePart = formatEquinsaDateTime(new Date(t), timeZone).slice(11);
  const [hh, mm, ss] = timePart.split(":").map((n) => Number.parseInt(n, 10));
  return t - (hh * 3600 + mm * 60 + ss) * 1000;
}

function normalizeToMadridDateTime(
  raw: string | undefined,
  isEnd: boolean
): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // Already Equinsa format "YYYY-MM-DD HH:mm[:ss]"
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(:\d{2})?$/.test(trimmed)) {
    return trimmed.length === 16 ? `${trimmed}:00` : trimmed;
  }

  // Date-only "YYYY-MM-DD"
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return isEnd ? `${trimmed} 23:59:59` : `${trimmed} 00:00:00`;
  }

  // Spanish "DD-MM-YYYY HH:mm[:ss]"
  const esMatch = trimmed.match(
    /^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/
  );
  if (esMatch) {
    return `${esMatch[3]}-${esMatch[2]}-${esMatch[1]} ${esMatch[4]}:${esMatch[5]}:${
      esMatch[6] ?? "00"
    }`;
  }

  // ISO8601 (with T, Z, or offset)
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return formatEquinsaDateTime(new Date(parsed), "Europe/Madrid");
  }

  return undefined;
}

export function classifyEquinsaReservation(
  input: {
    idEstres?: number | string | null;
    status?: "confirmed" | "cancelled" | "expired";
    startTime?: string;
    endTime?: string;
  },
  nowMs = Date.now()
): {
  status: "confirmed" | "cancelled" | "expired";
  tab: "today" | "upcoming" | "expired";
} {
  const est =
    input.idEstres !== undefined && input.idEstres !== null && input.idEstres !== ""
      ? Number(input.idEstres)
      : undefined;

  if (est !== undefined && Number.isFinite(est) && est !== 0) {
    if (est === 2 || est === 3) {
      return { status: "cancelled", tab: "expired" };
    }
    if (est === 4) {
      // Equinsa 120-min auto-expiry ("Anulada")
      return { status: "expired", tab: "expired" };
    }
  }

  if (input.status === "cancelled") {
    return { status: "cancelled", tab: "expired" };
  }
  if (input.status === "expired") {
    return { status: "expired", tab: "expired" };
  }

  const nowMadridStr = formatEquinsaDateTime(new Date(nowMs), "Europe/Madrid");
  const normStart = normalizeToMadridDateTime(input.startTime, false);
  const normEnd = normalizeToMadridDateTime(input.endTime, true);

  if (normEnd && normEnd < nowMadridStr) {
    return { status: "expired", tab: "expired" };
  }
  if (normStart && normStart > nowMadridStr) {
    return { status: "confirmed", tab: "upcoming" };
  }
  return { status: "confirmed", tab: "today" };
}

export function toEquinsaPass(p: ScrapedPass, idx: number): EquinsaPass {
  return {
    id: p.id || `pass-${idx + 1}`,
    nombre: p.nombre,
    ...(p.email ? { email: p.email } : {}),
    tipoDePase: p.tipoDePase || "I+D6 - PTA I+D6",
    estadoPresencia: p.estadoPresencia,
    ...(p.ultimoMovimiento ? { ultimoMovimiento: p.ultimoMovimiento } : {}),
    ...(p.inicioValidez ? { inicioValidez: p.inicioValidez } : {}),
    ...(p.finValidez ? { finValidez: p.finValidez } : {}),
    ...(p.numeroPlaza ? { numeroPlaza: p.numeroPlaza } : {}),
    matriculas: p.matriculas,
  };
}

/**
 * Equinsa Parking reader & writer:
 * 1. Live Equinsa SPA JSON API using authenticated Bearer token captured in memory
 * 2. Deterministic DOM scraping / modal UI (simulator or /panel DOM fallback)
 * 3. AgenticExtractor self-healing DOM/Gemini fallback
 */
export class EquinsaReader {
  private readonly extractor: AgenticExtractor;

  constructor(extractor: AgenticExtractor) {
    this.extractor = extractor;
  }

  private hasSpaSession(session?: AuthenticatedSessionContext): boolean {
    return (
      Boolean(session?.accessToken) ||
      Object.keys(session?.authHeaders ?? {}).length > 0
    );
  }

  async scrapePortal(
    page: Page,
    site: SiteProfile,
    session?: AuthenticatedSessionContext
  ): Promise<PortalScrapeResult> {
    if (site.portalType === "equinsa" && session && this.hasSpaSession(session)) {
      try {
        const apiResult = await this.scrapeEquinsaApiWithRetry(
          page,
          site,
          session
        );
        if (apiResult) {
          return apiResult;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "unknown error";
        console.warn(`[EquinsaReader] API scrape fallback: exception / ${msg}`);
      }
    } else if (site.portalType === "equinsa" && page.url().includes("/panel")) {
      console.warn(
        "[EquinsaReader] API scrape fallback: no accessToken/authHeaders captured on /panel"
      );
    }

    if (site.portalType === "equinsa") {
      try {
        const deterministic = await this.scrapeEquinsaDeterministic(page, site);
        if (deterministic) {
          return deterministic;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "unknown error";
        console.warn(`[EquinsaReader] DOM scrape fallback: ${msg}`);
      }
    }

    return this.scrapeAgentic(page, site);
  }

  private async requestSpaJson<T>(
    page: Page,
    relativePath: string,
    token: string | undefined,
    authHeaders: Record<string, string>,
    options?: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown }
  ): Promise<{ status: number; data: T | null; error?: string }> {
    const method = options?.method ?? "GET";
    const reqHeaders: Record<string, string> = {
      Accept: "application/json",
      ...authHeaders,
    };
    if (options?.body !== undefined) {
      reqHeaders["Content-Type"] = "application/json";
    }
    if (token && !reqHeaders.authorization && !reqHeaders.Authorization) {
      reqHeaders.Authorization = `Bearer ${token}`;
    }

    return page.evaluate(
      async ({ pathArg, methodArg, headersArg, bodyArg }) => {
        try {
          const response = await fetch(pathArg, {
            method: methodArg,
            credentials: "include",
            headers: headersArg,
            body: bodyArg,
          });
          const text = await response.text().catch(() => "");
          let json: unknown = null;
          if (text) {
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
          }
          if (!response.ok) {
            return {
              status: response.status,
              data: json,
              error: text ? text.slice(0, 240) : `HTTP ${response.status}`,
            };
          }
          return { status: response.status, data: json };
        } catch (err) {
          return {
            status: 0,
            data: null,
            error: err instanceof Error ? err.message : "fetch failed",
          };
        }
      },
      {
        pathArg: relativePath,
        methodArg: method,
        headersArg: reqHeaders,
        bodyArg:
          options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      }
    ) as Promise<{ status: number; data: T | null; error?: string }>;
  }

  private async requestSpaWithReauth<T>(
    page: Page,
    session: AuthenticatedSessionContext,
    relativePath: string,
    options?: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown }
  ): Promise<{ status: number; data: T | null; error?: string }> {
    let res = await this.requestSpaJson<T>(
      page,
      relativePath,
      session.accessToken,
      session.authHeaders,
      options
    );
    if (res.status === 401 || res.status === 403) {
      await session.reauthenticate();
      res = await this.requestSpaJson<T>(
        page,
        relativePath,
        session.accessToken,
        session.authHeaders,
        options
      );
    }
    return res;
  }

  private async scrapeEquinsaApiWithRetry(
    page: Page,
    site: SiteProfile,
    session: AuthenticatedSessionContext
  ): Promise<PortalScrapeResult | null> {
    if (!this.hasSpaSession(session)) return null;

    const statsRes = await this.requestSpaWithReauth<EquinsaStatsResponse>(
      page,
      session,
      "/api/estadisticas_empresa_inquilina"
    );

    if (!statsRes.data || statsRes.status < 200 || statsRes.status >= 300) {
      console.warn(
        `[EquinsaReader] API scrape fallback: /api/estadisticas_empresa_inquilina status=${statsRes.status}${
          statsRes.error ? ` / ${statsRes.error}` : ""
        }`
      );
      return null;
    }

    const stats = statsRes.data;

    // Paginate /api/base_datos/pas with pageSize = 50 (matching Equinsa SPA)
    const allPassRows: EquinsaPassRow[] = [];
    let tipPasMap: Record<string, string> = {
      "13": "I+D6 - PTA I+D6",
      "14": "I+D6 (reserva) - PTA I+D6",
    };

    const pageSize = 50;
    let offset = 0;
    let totalExpected: number | undefined;
    const maxPages = 25;

    for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
      const ooc = encodeURIComponent(
        JSON.stringify({
          offset,
          limit: pageSize,
          parametros: {},
          filtros: {},
        })
      );
      const pasRes = await this.requestSpaWithReauth<
        EquinsaTableResponse<EquinsaPassRow>
      >(page, session, `/api/base_datos/pas?_ooc=${ooc}`);

      if (!pasRes.data || pasRes.status < 200 || pasRes.status >= 300) {
        console.warn(
          `[EquinsaReader] API scrape fallback: /api/base_datos/pas status=${pasRes.status}${
            pasRes.error ? ` / ${pasRes.error}` : ""
          }`
        );
        if (allPassRows.length === 0) {
          return null;
        }
        break;
      }

      if (!Array.isArray(pasRes.data.filas)) {
        break;
      }

      if (pasRes.data.definicionCampos?.id_tippas?.dominio_valores) {
        tipPasMap = {
          ...tipPasMap,
          ...pasRes.data.definicionCampos.id_tippas.dominio_valores,
        };
      }

      const rows = pasRes.data.filas;
      if (rows.length === 0) {
        break;
      }

      allPassRows.push(...rows);

      if (typeof pasRes.data.totalFilasDisponibles === "number") {
        totalExpected = pasRes.data.totalFilasDisponibles;
      }

      if (totalExpected !== undefined && allPassRows.length >= totalExpected) {
        break;
      }

      if (totalExpected === undefined && rows.length < pageSize) {
        break;
      }

      offset += rows.length;
    }

    const passes: ScrapedPass[] = allPassRows.map((row, idx) => ({
      id: row.id_pas !== undefined ? String(row.id_pas) : `pass-${idx + 1}`,
      nombre:
        row.nomape?.trim() ||
        [row.nom, row.ape].filter(Boolean).join(" ").trim() ||
        `Employee ${idx + 1}`,
      email: row.corele?.trim() || undefined,
      tipoDePase:
        (row.id_tippas !== null &&
          row.id_tippas !== undefined &&
          tipPasMap[String(row.id_tippas)]) ||
        site.passType ||
        "I+D6 - PTA I+D6",
      estadoPresencia: mapPresenceCode(row.id_estpre),
      ultimoMovimiento: row.ultmov || undefined,
      inicioValidez: row.inival || undefined,
      finValidez: row.finval || undefined,
      numeroPlaza: row.numpla || undefined,
      matriculas: parsePlates(row.lismat),
    }));

    const passNameById = new Map<string, string>();
    for (const p of passes) {
      if (p.id) passNameById.set(p.id, p.nombre);
    }

    const resOoc = encodeURIComponent(
      JSON.stringify({
        offset: 0,
        limit: 100,
        parametros: {},
        filtros: {},
      })
    );
    const resResp = await this.requestSpaWithReauth<
      EquinsaTableResponse<EquinsaResRow>
    >(page, session, `/api/base_datos/res?_ooc=${resOoc}`);

    if (resResp.status < 200 || resResp.status >= 300) {
      console.warn(
        `[EquinsaReader] API scrape warning: /api/base_datos/res status=${resResp.status}${
          resResp.error ? ` / ${resResp.error}` : ""
        }`
      );
    }

    const domainPassNames =
      resResp.data?.definicionCampos?.id_pas?.dominio_valores ?? {};
    const nowMs = Date.now();

    const reservations: ScrapedReservation[] = (resResp.data?.filas ?? []).map(
      (r, idx) => {
        const titular =
          (r.id_pas !== null &&
            r.id_pas !== undefined &&
            (passNameById.get(String(r.id_pas)) ||
              domainPassNames[String(r.id_pas)])) ||
          "Visitor";

        const { status, tab } = classifyEquinsaReservation(
          {
            idEstres: r.id_estres,
            startTime: r.fechorini || undefined,
            endTime: r.fechorfin || undefined,
          },
          nowMs
        );

        return {
          id: r.id_res !== undefined ? String(r.id_res) : `res-${idx + 1}`,
          localizador: r.loc || `RES-${r.id_res ?? idx + 1}`,
          titular,
          fechaInicio: r.fechorini || undefined,
          fechaFin: r.fechorfin || undefined,
          plazaAsignada: r.plaasi && r.plaasi !== "-" ? r.plaasi : undefined,
          matriculas: parsePlates(r.lismat),
          fechaUso: r.fechoruso || undefined,
          observaciones: r.obs || undefined,
          status,
          tab,
        };
      }
    );

    const totalSpots =
      typeof stats.empresa_inquilina?.platot === "number" &&
      stats.empresa_inquilina.platot > 0
        ? stats.empresa_inquilina.platot
        : site.totalSlots;

    const { slots, status } = buildSlotsAndStatus(
      site,
      passes,
      reservations,
      new Date().toISOString(),
      {
        totalSlotsOverride: totalSpots,
        occupiedCountOverride:
          typeof stats.total_plazas_ocupadas === "number"
            ? stats.total_plazas_ocupadas
            : undefined,
        reservedCountOverride:
          typeof stats.total_reservas_hoy === "number"
            ? stats.total_reservas_hoy
            : undefined,
      }
    );

    return {
      status,
      slots,
      passes,
      reservations,
      meta: {
        totalPasses:
          typeof stats.numero_total_pases === "number"
            ? stats.numero_total_pases
            : passes.length,
        accessesToday: stats.numero_accesos_hoy ?? 0,
        incidentsToday: stats.numero_incidencias_hoy ?? 0,
        tenant: stats.empresa_inquilina?.nom || site.tenant,
      },
      extractionMethod: "equinsa-api",
    };
  }

  private async scrapeEquinsaDeterministic(
    page: Page,
    site: SiteProfile
  ): Promise<PortalScrapeResult | null> {
    const passesTabSel = site.selectors.passesTab;
    const passesRowsSel = site.selectors.passesTableRows;
    const resTabSel = site.selectors.reservationsTab;
    const resTodaySel = site.selectors.reservationsTodayTab;
    const resRowsSel = site.selectors.reservationsTableRows;

    if (!passesRowsSel || !resRowsSel) return null;

    if (passesTabSel && (await page.locator(passesTabSel).count()) > 0) {
      await page.locator(passesTabSel).first().click();
      await page
        .locator(passesRowsSel)
        .first()
        .waitFor({ state: "visible", timeout: 4000 })
        .catch(() => undefined);
    }

    const passes = await page.locator(passesRowsSel).evaluateAll((rows) => {
      return rows
        .map((row) => {
          const cells = Array.from(row.querySelectorAll("td")).map((td) =>
            (td.textContent ?? "").replace(/\s+/g, " ").trim()
          );
          if (cells.length < 3) return null;

          const nombre = cells[0] || "Employee";
          if (/no hay datos disponibles/i.test(nombre)) return null;
          const tipoDePase = cells[1] || undefined;
          const rawPresence = (cells[2] || "").toLowerCase();
          let estadoPresencia: "Presente" | "Ausente" | "En paso" | "Indefinido" =
            "Indefinido";
          if (rawPresence.includes("presente")) estadoPresencia = "Presente";
          else if (rawPresence.includes("paso")) estadoPresencia = "En paso";
          else if (rawPresence.includes("ausente")) estadoPresencia = "Ausente";

          const ultimoMovimiento =
            cells[3] && cells[3] !== "-" ? cells[3] : undefined;
          const inicioValidez =
            cells[4] && cells[4] !== "-" ? cells[4] : undefined;
          const hasFinValidez = cells.length >= 8;
          const finValidez =
            hasFinValidez && cells[5] && cells[5] !== "-"
              ? cells[5]
              : undefined;
          const plazaCell = hasFinValidez ? cells[6] : cells[5];
          const platesCell = hasFinValidez ? cells[7] : cells[6];
          const numeroPlaza =
            plazaCell && plazaCell !== "-" ? plazaCell : undefined;
          const matriculas = (platesCell || "")
            .split(/[,;\n\s]+/)
            .map((s) => s.trim())
            .filter((s) => s && s !== "-");

          return {
            nombre,
            tipoDePase,
            estadoPresencia,
            ultimoMovimiento,
            inicioValidez,
            finValidez,
            numeroPlaza,
            matriculas,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
    });

    if (resTabSel && (await page.locator(resTabSel).count()) > 0) {
      await page.locator(resTabSel).first().click();
      if (resTodaySel && (await page.locator(resTodaySel).count()) > 0) {
        await page.locator(resTodaySel).first().click();
      }
      await page
        .locator("#reservations-table, [data-testid='reservations-table'], table")
        .first()
        .waitFor({ state: "visible", timeout: 4000 })
        .catch(() => undefined);
    }

    const rawReservations = await page.locator(resRowsSel).evaluateAll((rows) => {
      return rows
        .map((row) => {
          const cells = Array.from(row.querySelectorAll("td")).map((td) =>
            (td.textContent ?? "").replace(/\s+/g, " ").trim()
          );
          if (cells.length < 2) return null;
          const localizador = cells[0];
          const titular = cells[1];
          if (
            !localizador ||
            /sin reservas|no hay datos disponibles/i.test(localizador)
          ) {
            return null;
          }
          const fechaInicio = cells[2] || undefined;
          const fechaFin = cells[3] || undefined;
          const plazaAsignada =
            cells[4] && cells[4] !== "-" ? cells[4] : undefined;
          const matriculas = (cells[5] || "")
            .split(/[,;\n\s]+/)
            .map((s) => s.trim())
            .filter((s) => s && s !== "-");
          const observaciones = cells[6] || undefined;
          return {
            localizador,
            titular,
            fechaInicio,
            fechaFin,
            plazaAsignada,
            matriculas,
            observaciones,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
    });

    const nowMs = Date.now();
    const reservations: ScrapedReservation[] = rawReservations.map((r) => {
      const classified = classifyEquinsaReservation(
        {
          startTime: r.fechaInicio,
          endTime: r.fechaFin,
        },
        nowMs
      );
      return {
        ...r,
        status: classified.status,
        tab: classified.tab,
      };
    });

    const tableCount = await page.locator("table").count();
    if (tableCount === 0 && passes.length === 0 && reservations.length === 0) {
      return null;
    }

    const { slots, status } = buildSlotsAndStatus(site, passes, reservations);
    return {
      status,
      slots,
      passes,
      reservations,
      meta: {
        totalPasses: passes.length,
        accessesToday: 0,
        incidentsToday: 0,
        tenant: site.tenant,
      },
      extractionMethod: "deterministic",
    };
  }

  private async scrapeAgentic(
    page: Page,
    site: SiteProfile
  ): Promise<PortalScrapeResult> {
    const snapshot = await captureDomSnapshot(page);
    const extracted = await this.extractor.extractParkingData(snapshot, site);
    const { slots, status } = buildSlotsAndStatus(
      site,
      extracted.passes,
      extracted.reservations
    );

    if (extracted.explicitCounts) {
      const counts = extracted.explicitCounts;
      if (
        typeof counts.totalSlots === "number" &&
        typeof counts.occupiedSlots === "number" &&
        extracted.passes.length === 0
      ) {
        const total = counts.totalSlots;
        const occ = Math.min(total, counts.occupiedSlots);
        const res = Math.min(total - occ, counts.reservedSlots ?? 0);
        const avail = Math.max(0, total - occ - res);
        status.totalSlots = total;
        status.occupiedSlots = occ;
        status.reservedSlots = res;
        status.availableSlots = avail;
        status.isFull = avail === 0;
      }
    }

    return {
      status,
      slots,
      passes: extracted.passes,
      reservations: extracted.reservations,
      meta: {
        totalPasses: extracted.passes.length,
        accessesToday: 0,
        incidentsToday: 0,
        tenant: site.tenant,
      },
      extractionMethod: extracted.source,
    };
  }

  async createReservationViaApi(
    page: Page,
    site: SiteProfile,
    input: CreateReservationRequest,
    preferredSlotCode: string,
    session: AuthenticatedSessionContext
  ): Promise<CreatedPortalReservation> {
    const { nom, ape } = splitGuestName(input.guestName);
    const passObs = [
      TEMP_PASS_OBS_PREFIX,
      input.requestedBy ? `Host: ${input.requestedBy}` : "",
      input.notes ?? "",
    ]
      .filter(Boolean)
      .join(" ");

    // 1. Create temporary reservation-enabled visitor pass (id_tippas: 14)
    const pasCreate = await this.requestSpaWithReauth<EquinsaInsertResponse>(
      page,
      session,
      "/api/base_datos/pas",
      {
        method: "POST",
        body: {
          id_empinq: 33,
          nom,
          ape,
          corele: input.guestEmail,
          id_tippas: 14,
          id_estpre: 0,
          blo: 0,
          obs: passObs.slice(0, 500),
        },
      }
    );

    const idPas = parseInsertedId(pasCreate.data);
    if (
      pasCreate.status < 200 ||
      pasCreate.status >= 300 ||
      idPas === undefined
    ) {
      const codigoError = pasCreate.data?.codigo_error;
      const decoded = codigoError
        ? EQUINSA_RESERVATION_ERROR_CODES[codigoError]?.message
        : undefined;
      console.warn(
        "[EquinsaReader] write failed:",
        "/api/base_datos/pas",
        pasCreate.status,
        codigoError ?? "-",
        decoded ?? "-",
        pasCreate.error ?? "-"
      );
      throw new ApiError(
        502,
        "EQUINSA_PASS_CREATE_FAILED",
        `Failed to create temporary visitor pass in Equinsa (status=${pasCreate.status}, codigo_error=${codigoError ?? "none"}${
          decoded ? `, decoded=${decoded}` : ""
        }${pasCreate.error ? `, raw=${pasCreate.error}` : ""})`
      );
    }

    const createdResIds: number[] = [];

    try {
      // 2. Discover allowed zone id_zon via /api/zonas_acceso_pase (fallback 3)
      let idZon = 3;
      const zonasRes = await this.requestSpaWithReauth<unknown>(
        page,
        session,
        `/api/zonas_acceso_pase?id_empinq=33&id_pas=${idPas}`
      ).catch(() => ({ status: 0, data: null }));
      if (zonasRes.status >= 200 && zonasRes.status < 300 && zonasRes.data) {
        const list = Array.isArray(zonasRes.data)
          ? zonasRes.data
          : Array.isArray((zonasRes.data as { zonas?: unknown[] }).zonas)
            ? (zonasRes.data as { zonas: unknown[] }).zonas
            : Array.isArray((zonasRes.data as { filas?: unknown[] }).filas)
              ? (zonasRes.data as { filas: unknown[] }).filas
              : [];
        const firstZone = list.find(
          (z): z is { id_zon?: number } =>
            Boolean(z && typeof z === "object" && typeof (z as { id_zon?: unknown }).id_zon === "number")
        );
        if (firstZone?.id_zon) {
          idZon = firstZone.id_zon;
        }
      }

      // 3. Attach license plate(s) if provided
      const plates = parsePlates(input.licensePlate);
      if (plates.length > 0) {
        const ideOoc = encodeURIComponent(
          JSON.stringify({ offset: 0, limit: 1, parametros: {}, filtros: {} })
        );
        const ideDefRes = await this.requestSpaWithReauth<
          EquinsaTableResponse<Record<string, unknown>>
        >(page, session, `/api/base_datos/idepas?_ooc=${ideOoc}`);

        let matriculaTypeId = 1;
        const tipoValues =
          ideDefRes.data?.definicionCampos?.id_tipidepas?.dominio_valores;
        if (tipoValues) {
          for (const [k, label] of Object.entries(tipoValues)) {
            if (/matr[ií]cula/i.test(String(label))) {
              const parsed = Number.parseInt(k, 10);
              if (Number.isFinite(parsed)) {
                matriculaTypeId = parsed;
                break;
              }
            }
          }
        }

        const patchRes = await this.requestSpaWithReauth<EquinsaInsertResponse>(
          page,
          session,
          "/api/base_datos/idepas",
          {
            method: "PATCH",
            body: {
              insertar: plates.map((plate) => ({
                id_pas: idPas,
                id_tipidepas: matriculaTypeId,
                ide: plate,
              })),
              actualizar: [],
              eliminar: [],
            },
          }
        );

        if (patchRes.status < 200 || patchRes.status >= 300) {
          const codigoError = patchRes.data?.codigo_error;
          const decoded = codigoError
            ? EQUINSA_RESERVATION_ERROR_CODES[codigoError]?.message
            : undefined;
          console.warn(
            "[EquinsaReader] write failed:",
            "/api/base_datos/idepas",
            patchRes.status,
            codigoError ?? "-",
            decoded ?? "-",
            patchRes.error ?? "-"
          );
          throw new ApiError(
            502,
            "EQUINSA_PLATE_ATTACH_FAILED",
            `Failed to attach license plate(s) to visitor pass (status=${patchRes.status}, codigo_error=${codigoError ?? "none"}${
              decoded ? `, decoded=${decoded}` : ""
            }${patchRes.error ? `, raw=${patchRes.error}` : ""})`
          );
        }
      }

      // 4. Split multi-day booking into Equinsa segments (<= 24h each, max 14 segments)
      const segments = splitIntoEquinsaSegments(input.startTime, input.endTime);
      const resObs = (
        [
          input.notes,
          input.requestedBy ? `Solicitado por: ${input.requestedBy}` : "",
          `Email: ${input.guestEmail}`,
        ]
          .filter(Boolean)
          .join(" | ") || "Visitor reservation via REWE ParkingTA"
      ).slice(0, 250);

      for (const seg of segments) {
        const resInsert = await this.requestSpaWithReauth<EquinsaInsertResponse>(
          page,
          session,
          "/api/base_datos/res",
          {
            method: "POST",
            body: {
              id_empinq: 33,
              id_pas: idPas,
              id_zon: idZon,
              fechorini: seg.fechorini,
              fechorfin: seg.fechorfin,
              obs: resObs,
              plaasi: "-",
            },
          }
        );

        let idRes = parseInsertedId(resInsert.data);

        if (
          resInsert.status >= 200 &&
          resInsert.status < 300 &&
          idRes === undefined
        ) {
          const keys =
            resInsert.data && typeof resInsert.data === "object"
              ? Object.keys(resInsert.data).join(",")
              : String(resInsert.data);
          console.warn(
            `[EquinsaReader] POST /api/base_datos/res ${resInsert.status} keys=${keys || "empty"}`
          );

          const recoveryOoc = encodeURIComponent(
            JSON.stringify({ offset: 0, limit: 20, parametros: {}, filtros: {} })
          );
          const recoveryRead = await this.requestSpaWithReauth<
            EquinsaTableResponse<EquinsaResRow>
          >(page, session, `/api/base_datos/res?_ooc=${recoveryOoc}`);

          const recovered = (recoveryRead.data?.filas ?? []).find((r) => {
            const rowPassId = toNumericId(r.id_pas);
            const rowResId = toNumericId(r.id_res);
            return (
              rowPassId === idPas &&
              rowResId !== undefined &&
              !createdResIds.includes(rowResId)
            );
          });
          idRes = toNumericId(recovered?.id_res);
        }

        if (
          resInsert.status < 200 ||
          resInsert.status >= 300 ||
          idRes === undefined
        ) {
          const codigoError = resInsert.data?.codigo_error?.trim();
          const mapped = codigoError
            ? EQUINSA_RESERVATION_ERROR_CODES[codigoError]
            : undefined;
          const errMsg =
            mapped?.message ||
            resInsert.data?.error ||
            resInsert.data?.mensaje ||
            resInsert.error ||
            `HTTP ${resInsert.status}`;

          console.warn(
            "[EquinsaReader] write failed:",
            "/api/base_datos/res",
            resInsert.status,
            codigoError ?? "-",
            mapped?.message ?? "-",
            resInsert.error ?? "-"
          );

          const fullDetails = `codigo_error=${codigoError ?? "none"}${
            mapped?.message ? ` (${mapped.message})` : ""
          }${resInsert.error ? ` | raw=${resInsert.error}` : ""}`;

          if (
            mapped?.statusCode === 409 ||
            /full|complet|sin plazas|no hay plazas|409/i.test(errMsg)
          ) {
            throw new ApiError(
              409,
              mapped?.code ?? "PARKING_FULL",
              `${errMsg} [${fullDetails}]`
            );
          }

          throw new ApiError(
            mapped?.statusCode ?? 502,
            mapped?.code ?? "EQUINSA_RESERVATION_CREATE_FAILED",
            `Failed to create Equinsa reservation (status=${resInsert.status}, ${fullDetails})`
          );
        }

        createdResIds.push(idRes);
      }

      // 4. Read back real Equinsa-generated loc (Localizador) and plaasi
      const primaryIdRes = createdResIds[0];
      const resReadOoc = encodeURIComponent(
        JSON.stringify({ offset: 0, limit: 20, parametros: {}, filtros: {} })
      );
      const resRead = await this.requestSpaWithReauth<
        EquinsaTableResponse<EquinsaResRow>
      >(page, session, `/api/base_datos/res?_ooc=${resReadOoc}`);

      const matched = (resRead.data?.filas ?? []).find(
        (r) =>
          toNumericId(r.id_res) === primaryIdRes ||
          toNumericId(r.id_pas) === idPas
      );

      return {
        localizador: matched?.loc?.trim() || String(primaryIdRes),
        slotCode:
          matched?.plaasi && matched.plaasi !== "-"
            ? matched.plaasi
            : preferredSlotCode,
        idPas,
        idResList: createdResIds,
      };
    } catch (err) {
      // Rollback any created reservations and the temporary pass so no orphans remain
      for (const rId of createdResIds) {
        await this.requestSpaWithReauth(
          page,
          session,
          `/api/base_datos/res?id_res=${rId}`,
          { method: "DELETE" }
        ).catch(() => undefined);
      }
      await this.requestSpaWithReauth(
        page,
        session,
        `/api/base_datos/pas?id_pas=${idPas}`,
        { method: "DELETE" }
      ).catch(() => undefined);
      throw err;
    }
  }

  async cancelReservationViaApi(
    page: Page,
    session: AuthenticatedSessionContext,
    idOrLocator: string,
    tracked?: { idResList?: number[]; idPas?: number }
  ): Promise<boolean> {
    const resOoc = encodeURIComponent(
      JSON.stringify({ offset: 0, limit: 100, parametros: {}, filtros: {} })
    );
    const resResp = await this.requestSpaWithReauth<
      EquinsaTableResponse<EquinsaResRow>
    >(page, session, `/api/base_datos/res?_ooc=${resOoc}`);

    const allRows = resResp.data?.filas ?? [];
    const matchingRows = allRows.filter(
      (r) =>
        String(r.id_res) === idOrLocator ||
        (r.loc && r.loc.toUpperCase() === idOrLocator.toUpperCase())
    );

    const targetResIds = new Set<number>(tracked?.idResList ?? []);
    let associatedPassId: number | undefined = tracked?.idPas;

    for (const row of matchingRows) {
      const rowResId = toNumericId(row.id_res);
      const rowPasId = toNumericId(row.id_pas);
      if (rowResId !== undefined) targetResIds.add(rowResId);
      if (associatedPassId === undefined && rowPasId !== undefined) {
        associatedPassId = rowPasId;
      }
    }

    if (targetResIds.size === 0) {
      return false;
    }

    for (const idRes of targetResIds) {
      const delRes = await this.requestSpaWithReauth(
        page,
        session,
        `/api/base_datos/res?id_res=${idRes}`,
        { method: "DELETE" }
      );
      if (delRes.status < 200 || delRes.status >= 300) {
        throw new ApiError(
          502,
          "EQUINSA_RESERVATION_DELETE_FAILED",
          `Failed to delete Equinsa reservation id_res=${idRes} (status=${delRes.status})`
        );
      }
    }

    // Clean up temporary visitor pass if it has no remaining active reservations
    if (associatedPassId !== undefined) {
      let shouldDeletePass = tracked?.idPas === associatedPassId;

      if (!shouldDeletePass) {
        const pasOoc = encodeURIComponent(
          JSON.stringify({ offset: 0, limit: 200, parametros: {}, filtros: {} })
        );
        const pasResp = await this.requestSpaWithReauth<
          EquinsaTableResponse<EquinsaPassRow>
        >(page, session, `/api/base_datos/pas?_ooc=${pasOoc}`);
        const passRow = (pasResp.data?.filas ?? []).find(
          (p) => toNumericId(p.id_pas) === associatedPassId
        );
        if (
          passRow &&
          toNumericId(passRow.id_tippas) === 14 &&
          typeof passRow.obs === "string" &&
          passRow.obs.startsWith(TEMP_PASS_OBS_PREFIX)
        ) {
          shouldDeletePass = true;
        }
      }

      if (shouldDeletePass) {
        const afterRes = await this.requestSpaWithReauth<
          EquinsaTableResponse<EquinsaResRow>
        >(page, session, `/api/base_datos/res?_ooc=${resOoc}`);
        const stillHasActive = (afterRes.data?.filas ?? []).some((r) => {
          const rPas = toNumericId(r.id_pas);
          const rRes = toNumericId(r.id_res) ?? -1;
          const rEst =
            typeof r.id_estres === "number"
              ? r.id_estres
              : typeof r.id_estres === "string" && /^\d+$/.test(r.id_estres)
                ? Number.parseInt(r.id_estres, 10)
                : undefined;
          return (
            rPas === associatedPassId &&
            !targetResIds.has(rRes) &&
            (rEst === 0 || rEst === 1)
          );
        });

        if (!stillHasActive) {
          await this.requestSpaWithReauth(
            page,
            session,
            `/api/base_datos/pas?id_pas=${associatedPassId}`,
            { method: "DELETE" }
          ).catch(() => undefined);
        }
      }
    }

    return true;
  }

  async createReservationViaUi(
    page: Page,
    site: SiteProfile,
    input: CreateReservationRequest,
    preferredSlotCode: string,
    session?: AuthenticatedSessionContext
  ): Promise<CreatedPortalReservation> {
    if (
      site.portalType === "equinsa" &&
      session &&
      this.hasSpaSession(session)
    ) {
      return this.createReservationViaApi(
        page,
        site,
        input,
        preferredSlotCode,
        session
      );
    }

    if (
      site.selectors.reservationsTab &&
      (await page.locator(site.selectors.reservationsTab).count()) > 0
    ) {
      await page.locator(site.selectors.reservationsTab).first().click();
    }
    if (
      site.selectors.reservationsTodayTab &&
      (await page.locator(site.selectors.reservationsTodayTab).count()) > 0
    ) {
      await page.locator(site.selectors.reservationsTodayTab).first().click();
    }

    let addBtnSel = site.selectors.addReservationButton;
    if (!addBtnSel || (await page.locator(addBtnSel).count()) === 0) {
      const snapshot = await captureDomSnapshot(page);
      const discovered = await this.extractor.identifyFormSelectors(
        snapshot,
        "add_reservation"
      );
      addBtnSel = discovered.addReservationButton || addBtnSel;
    }

    if (!addBtnSel || (await page.locator(addBtnSel).count()) === 0) {
      throw new ApiError(
        502,
        "PORTAL_UI_UNAVAILABLE",
        "Could not find 'Añadir reserva' button on portal"
      );
    }

    await page.locator(addBtnSel).first().click();

    const modalSel =
      site.selectors.reservationModal || '[role="dialog"], .modal, dialog';
    await page
      .locator(modalSel)
      .first()
      .waitFor({ state: "visible", timeout: 5000 })
      .catch(() => undefined);

    let selGuest = site.selectors.fieldGuestName;
    let selStart = site.selectors.fieldStartTime;
    let selEnd = site.selectors.fieldEndTime;
    let selPlate = site.selectors.fieldLicensePlate;
    let selSlot = site.selectors.fieldSlotCode;
    let selNotes = site.selectors.fieldNotes;
    let selSubmit = site.selectors.submitReservationButton;

    if (!selGuest || (await page.locator(selGuest).count()) === 0) {
      const modalSnapshot = await captureDomSnapshot(page);
      const discovered = await this.extractor.identifyFormSelectors(
        modalSnapshot,
        "add_reservation"
      );
      selGuest = discovered.fieldGuestName || selGuest;
      selStart = discovered.fieldStartTime || selStart;
      selEnd = discovered.fieldEndTime || selEnd;
      selPlate = discovered.fieldLicensePlate || selPlate;
      selSlot = discovered.fieldSlotCode || selSlot;
      selNotes = discovered.fieldNotes || selNotes;
      selSubmit = discovered.submitReservationButton || selSubmit;
    }

    if (!selGuest || !selSubmit) {
      throw new ApiError(
        502,
        "PORTAL_FORM_UNAVAILABLE",
        "Reservation modal form fields could not be located"
      );
    }

    await page.locator(selGuest).first().fill(input.guestName);
    if (selStart && (await page.locator(selStart).count()) > 0) {
      await page.locator(selStart).first().fill(input.startTime);
    }
    if (selEnd && (await page.locator(selEnd).count()) > 0) {
      await page.locator(selEnd).first().fill(input.endTime);
    }
    if (
      selPlate &&
      input.licensePlate &&
      (await page.locator(selPlate).count()) > 0
    ) {
      await page.locator(selPlate).first().fill(input.licensePlate);
    }
    if (selSlot && (await page.locator(selSlot).count()) > 0) {
      const slotEl = page.locator(selSlot).first();
      const tagName = await slotEl.evaluate((el) => el.tagName.toLowerCase());
      if (tagName === "select") {
        await slotEl.selectOption(preferredSlotCode).catch(async () => {
          await slotEl.selectOption({ index: 0 }).catch(() => undefined);
        });
      } else {
        await slotEl.fill(preferredSlotCode);
      }
    }
    if (selNotes && (await page.locator(selNotes).count()) > 0) {
      const combinedNotes = [
        `Email: ${input.guestEmail}`,
        input.requestedBy ? `Solicitado por: ${input.requestedBy}` : "",
        input.notes ?? "",
      ]
        .filter(Boolean)
        .join(" | ");
      await page.locator(selNotes).first().fill(combinedNotes);
    }

    const beforeLocs = await this.readReservationLocators(page, site);

    await page.locator(selSubmit).first().click();

    await page.waitForTimeout(200);
    const modalError = await page
      .locator('[data-testid="modal-error"], .modal-error, [role="alert"]')
      .first()
      .textContent()
      .catch(() => null);

    if (modalError && modalError.trim().length > 0) {
      const msg = modalError.trim();
      if (/full|completo|sin plazas|no hay plazas|capacity|409/i.test(msg)) {
        throw new ApiError(409, "PARKING_FULL", msg);
      }
      throw new ApiError(400, "PORTAL_RESERVATION_REJECTED", msg);
    }

    await page
      .locator(modalSel)
      .first()
      .waitFor({ state: "hidden", timeout: 5000 })
      .catch(() => undefined);

    const rowsSel = site.selectors.reservationsTableRows || "table tbody tr";
    await page
      .locator(rowsSel)
      .first()
      .waitFor({ state: "visible", timeout: 4000 })
      .catch(() => undefined);

    const afterRows = await page.locator(rowsSel).evaluateAll((rows) =>
      rows.map((row) => {
        const cells = Array.from(row.querySelectorAll("td")).map((td) =>
          (td.textContent ?? "").replace(/\s+/g, " ").trim()
        );
        return {
          localizador: cells[0] || "",
          titular: cells[1] || "",
          plaza: cells[4] || "",
        };
      })
    );

    const createdRow =
      afterRows.find((r) => r.localizador && !beforeLocs.has(r.localizador)) ??
      afterRows.find(
        (r) =>
          r.titular.toLowerCase() === input.guestName.toLowerCase() &&
          Boolean(r.localizador)
      );

    if (!createdRow || !createdRow.localizador) {
      throw new ApiError(
        502,
        "PORTAL_CONFIRMATION_MISSING",
        "Reservation was submitted but no Localizador appeared in Reservas table"
      );
    }

    return {
      localizador: createdRow.localizador,
      slotCode:
        createdRow.plaza && createdRow.plaza !== "-"
          ? createdRow.plaza
          : preferredSlotCode,
    };
  }

  async cancelReservationViaUi(
    page: Page,
    site: SiteProfile,
    localizador: string,
    session?: AuthenticatedSessionContext,
    tracked?: { idResList?: number[]; idPas?: number }
  ): Promise<boolean> {
    if (
      site.portalType === "equinsa" &&
      session &&
      this.hasSpaSession(session)
    ) {
      return this.cancelReservationViaApi(page, session, localizador, tracked);
    }

    if (
      site.selectors.reservationsTab &&
      (await page.locator(site.selectors.reservationsTab).count()) > 0
    ) {
      await page.locator(site.selectors.reservationsTab).first().click();
    }
    if (
      site.selectors.reservationsTodayTab &&
      (await page.locator(site.selectors.reservationsTodayTab).count()) > 0
    ) {
      await page.locator(site.selectors.reservationsTodayTab).first().click();
    }

    const rowsSel = site.selectors.reservationsTableRows || "table tbody tr";
    const row = page.locator(rowsSel, { hasText: localizador }).first();
    if ((await row.count()) === 0) {
      return false;
    }

    const cancelSel =
      site.selectors.cancelReservationButton ||
      'button:has-text("Eliminar"), button:has-text("Cancelar")';

    page.once("dialog", (dialog) => dialog.accept().catch(() => undefined));
    await row.locator(cancelSel).first().click();
    await row.waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
    return true;
  }

  private async readReservationLocators(
    page: Page,
    site: SiteProfile
  ): Promise<Set<string>> {
    const rowsSel = site.selectors.reservationsTableRows || "table tbody tr";
    const locs = await page.locator(rowsSel).evaluateAll((rows) =>
      rows
        .map((r) => (r.querySelector("td")?.textContent ?? "").trim())
        .filter(Boolean)
    );
    return new Set(locs);
  }
}
