import type { BrowserManager } from "../agent/browserManager.js";
import {
  classifyEquinsaReservation,
  toEquinsaPass,
  type EquinsaReader,
  type PortalScrapeResult,
} from "../agent/equinsaReader.js";
import type { SiteProfile } from "../sites/types.js";
import {
  ApiError,
  type CreateReservationRequest,
  type DetailedReservation,
  type EquinsaPass,
  type ParkingSlot,
  type ParkingStatsResponse,
  type ParkingStatus,
  type Reservation,
  type SlotCountsSummary,
  type SlotType,
} from "../types.js";
import { Mutex } from "../utils/mutex.js";
import { TtlCache } from "../utils/ttlCache.js";
import type {
  ParkingReaderProvider,
  PassesReadOptions,
  ReadOptions,
  ReservationsReadOptions,
  SlotsReadOptions,
} from "./types.js";

interface StoredReservationRecord {
  siteId: string;
  reservation: DetailedReservation;
  idPas?: number;
  idResList?: number[];
}

function computeSlotCounts(slots: ParkingSlot[]): SlotCountsSummary {
  const avail = slots.filter((s) => s.status === "available");
  return {
    total: slots.length,
    available: {
      total: avail.length,
      standard: avail.filter((s) => s.type === "standard").length,
      electric: avail.filter((s) => s.type === "electric").length,
      disabled: avail.filter((s) => s.type === "disabled").length,
    },
  };
}

function selectAvailableSlotByType(
  slots: ParkingSlot[],
  input: CreateReservationRequest,
  siteName: string
): ParkingSlot {
  const requestedType: SlotType = input.vehicleType ?? "standard";
  let candidate = slots.find(
    (s) => s.status === "available" && s.type === requestedType
  );

  // Preserve compatibility with synthetic snapshots that omit standard bays altogether
  if (
    !candidate &&
    input.vehicleType === undefined &&
    !slots.some((s) => s.type === "standard")
  ) {
    candidate = slots.find((s) => s.status === "available");
  }

  if (!candidate) {
    const typeLabel =
      requestedType === "electric"
        ? "electric (EV)"
        : requestedType === "disabled"
          ? "accessible (PMR)"
          : "standard";
    throw new ApiError(
      409,
      "PARKING_FULL",
      `No available ${typeLabel} parking slots at '${siteName}'`
    );
  }
  return candidate;
}

export class BrowserParkingProvider implements ParkingReaderProvider {
  readonly mode: "simulator" | "live";
  private readonly browserManager: BrowserManager;
  private readonly reader: EquinsaReader;
  private readonly cache: TtlCache<PortalScrapeResult>;
  private readonly defaultPortalUrl?: string;
  private readonly baseUrl: string;
  private readonly portalAccount: string;
  private readonly allowLiveWrites: boolean;
  private readonly overlayMutex = new Mutex();
  private readonly reservationsById = new Map<string, StoredReservationRecord>();
  private readonly liveOverlayReservations = new Map<string, StoredReservationRecord>();
  private readonly nowFn: () => number;
  private overlaySeq = 2001;

  constructor(options: {
    mode: "simulator" | "live";
    browserManager: BrowserManager;
    reader: EquinsaReader;
    cacheTtlMs?: number;
    defaultPortalUrl?: string;
    baseUrl?: string;
    portalAccount?: string;
    allowLiveWrites?: boolean;
    nowFn?: () => number;
  }) {
    this.mode = options.mode;
    this.browserManager = options.browserManager;
    this.reader = options.reader;
    this.cache = new TtlCache<PortalScrapeResult>(options.cacheTtlMs ?? 15000);
    this.defaultPortalUrl = options.defaultPortalUrl;
    this.baseUrl = options.baseUrl ?? "http://localhost:4001";
    this.portalAccount = options.portalAccount ?? "Youssef.Ayad@rewe-group.com";
    this.allowLiveWrites = options.allowLiveWrites ?? false;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private resolvePortalUrl(site: SiteProfile): string {
    const url = site.portalUrl || this.defaultPortalUrl;
    if (!url) {
      throw new ApiError(
        500,
        "PORTAL_URL_MISSING",
        `No PORTAL_URL configured for site '${site.id}'`
      );
    }
    return url;
  }

  private shouldUseLocalOverlay(): boolean {
    return this.mode === "live" && !this.allowLiveWrites;
  }

  private getActiveOverlayForSite(siteId: string): DetailedReservation[] {
    const nowMs = this.nowFn();
    const result: DetailedReservation[] = [];
    for (const rec of this.liveOverlayReservations.values()) {
      if (rec.siteId !== siteId || rec.reservation.status !== "confirmed") continue;
      const classified = classifyEquinsaReservation(
        {
          status: rec.reservation.status,
          startTime: rec.reservation.startTime,
          endTime: rec.reservation.endTime,
        },
        nowMs
      );
      if (classified.status === "confirmed" && classified.tab === "today") {
        result.push(rec.reservation);
      }
    }
    return result;
  }

  private applyOverlayToSnapshot(
    site: SiteProfile,
    raw: PortalScrapeResult
  ): PortalScrapeResult {
    const activeOverlay = this.getActiveOverlayForSite(site.id);
    if (activeOverlay.length === 0) {
      return {
        ...raw,
        status: {
          ...raw.status,
          slotCounts: computeSlotCounts(raw.slots),
        },
      };
    }

    const slots = raw.slots.map((s) => ({ ...s }));
    let addedReserved = 0;

    for (const overlay of activeOverlay) {
      const overlayType = overlay.vehicleType ?? "standard";
      const target =
        slots.find(
          (s) => s.code === overlay.slotCode && s.status === "available"
        ) ??
        slots.find(
          (s) => s.status === "available" && s.type === overlayType
        ) ??
        (!overlay.vehicleType && !slots.some((s) => s.type === "standard")
          ? slots.find((s) => s.status === "available")
          : undefined);
      if (target) {
        target.status = "reserved";
        addedReserved++;
      }
    }

    const reservedSlots = raw.status.reservedSlots + addedReserved;
    const availableSlots = Math.max(
      0,
      raw.status.totalSlots - raw.status.occupiedSlots - reservedSlots
    );

    return {
      ...raw,
      slots,
      status: {
        ...raw.status,
        reservedSlots,
        availableSlots,
        isFull: availableSlots === 0,
        slotCounts: computeSlotCounts(slots),
      },
    };
  }

  private async getRawSnapshot(
    site: SiteProfile,
    refresh = false
  ): Promise<PortalScrapeResult> {
    if (!refresh) {
      const cached = this.cache.get(site.id);
      if (cached) return cached;
    }

    const portalUrl = this.resolvePortalUrl(site);
    const scraped = await this.browserManager.runWithAuthenticatedPage(
      site,
      portalUrl,
      (page, session) => this.reader.scrapePortal(page, site, session)
    );
    this.cache.set(site.id, scraped);
    return scraped;
  }

  private async getEffectiveSnapshot(
    site: SiteProfile,
    refresh = false
  ): Promise<PortalScrapeResult> {
    const raw = await this.getRawSnapshot(site, refresh);
    return this.applyOverlayToSnapshot(site, raw);
  }

  async getStatus(site: SiteProfile, options?: ReadOptions): Promise<ParkingStatus> {
    const snap = await this.getEffectiveSnapshot(site, Boolean(options?.refresh));
    return snap.status;
  }

  async getStats(
    site: SiteProfile,
    options?: ReadOptions
  ): Promise<ParkingStatsResponse> {
    const snap = await this.getEffectiveSnapshot(site, Boolean(options?.refresh));
    return {
      ...snap.status,
      totalPasses: snap.meta.totalPasses,
      accessesToday: snap.meta.accessesToday,
      incidentsToday: snap.meta.incidentsToday,
      tenant: snap.meta.tenant,
      portalAccount: this.portalAccount,
      mode: this.mode,
      allowLiveWrites: this.allowLiveWrites,
      extractionMethod: snap.extractionMethod,
    };
  }

  async getSlots(
    site: SiteProfile,
    options?: SlotsReadOptions
  ): Promise<ParkingSlot[]> {
    const snap = await this.getEffectiveSnapshot(site, Boolean(options?.refresh));
    if (options?.status) {
      return snap.slots.filter((s) => s.status === options.status);
    }
    return snap.slots;
  }

  async getPasses(
    site: SiteProfile,
    options?: PassesReadOptions
  ): Promise<EquinsaPass[]> {
    const snap = await this.getEffectiveSnapshot(site, Boolean(options?.refresh));
    let list = snap.passes.map((p, idx) => toEquinsaPass(p, idx));
    const q = options?.query?.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (p) =>
          p.nombre.toLowerCase().includes(q) ||
          (p.email ?? "").toLowerCase().includes(q) ||
          p.estadoPresencia.toLowerCase().includes(q) ||
          (p.numeroPlaza ?? "").toLowerCase().includes(q) ||
          p.matriculas.some((m) => m.toLowerCase().includes(q))
      );
    }
    return list;
  }

  async getDetailedReservations(
    site: SiteProfile,
    options?: ReservationsReadOptions
  ): Promise<DetailedReservation[]> {
    const snap = await this.getEffectiveSnapshot(site, Boolean(options?.refresh));
    const nowMs = this.nowFn();

    const byId = new Map<string, DetailedReservation>();
    const seenLocators = new Set<string>();

    for (const r of snap.reservations) {
      seenLocators.add(r.localizador);
      const storedRec = this.reservationsById.get(r.localizador);
      const stored = storedRec?.reservation;

      const emailMatch = r.observaciones?.match(/Email:\s*([^\s|]+)/i);
      const slotCode =
        r.plazaAsignada ?? stored?.slotCode ?? `${site.slotPrefix}01`;
      const startTime =
        r.fechaInicio ?? stored?.startTime ?? new Date(nowMs).toISOString();
      const endTime =
        r.fechaFin ?? stored?.endTime ?? new Date(nowMs).toISOString();

      const classified = classifyEquinsaReservation(
        {
          status: r.status,
          startTime,
          endTime,
        },
        nowMs
      );

      const detailed: DetailedReservation = {
        id: r.localizador,
        localizador: r.localizador,
        titular: r.titular,
        guestName: stored?.guestName ?? r.titular,
        guestEmail:
          emailMatch?.[1] ??
          stored?.guestEmail ??
          "visitor@rewe-parking.local",
        slotCode,
        plazaAsignada: slotCode,
        startTime,
        endTime,
        matriculas:
          r.matriculas.length > 0 ? r.matriculas : stored?.matriculas ?? [],
        fechaUso: r.fechaUso,
        observaciones: r.observaciones ?? stored?.observaciones,
        status: classified.status,
        tab: classified.tab,
        shareableLink: `${this.baseUrl}/api/v1/parking/reservations/${encodeURIComponent(
          r.localizador
        )}`,
        createdAt: stored?.createdAt ?? new Date(nowMs).toISOString(),
        source: "portal",
      };

      if (storedRec && storedRec.siteId === site.id) {
        this.reservationsById.set(r.localizador, {
          ...storedRec,
          reservation: detailed,
        });
      }

      byId.set(r.localizador, detailed);
    }

    // Prune stale portal entries from reservationsById that no longer exist on portal
    for (const [key, rec] of this.reservationsById.entries()) {
      if (
        rec.siteId === site.id &&
        rec.reservation.source === "portal" &&
        !seenLocators.has(key)
      ) {
        this.reservationsById.delete(key);
      }
    }

    for (const rec of this.liveOverlayReservations.values()) {
      if (rec.siteId !== site.id) continue;
      const classified = classifyEquinsaReservation(
        {
          status: rec.reservation.status,
          startTime: rec.reservation.startTime,
          endTime: rec.reservation.endTime,
        },
        nowMs
      );
      byId.set(rec.reservation.id, {
        ...rec.reservation,
        status: classified.status,
        tab: classified.tab,
      });
    }

    let list = Array.from(byId.values());
    const tab = options?.tab ?? "all";
    if (tab === "today" || tab === "upcoming" || tab === "expired") {
      list = list.filter((r) => r.tab === tab);
    }

    const q = options?.query?.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (r) =>
          r.localizador.toLowerCase().includes(q) ||
          r.guestName.toLowerCase().includes(q) ||
          r.guestEmail.toLowerCase().includes(q) ||
          r.slotCode.toLowerCase().includes(q) ||
          r.matriculas.some((m) => m.toLowerCase().includes(q))
      );
    }

    return list;
  }

  async refresh(site: SiteProfile): Promise<ParkingStatus> {
    this.cache.invalidate(site.id);
    const snap = await this.getEffectiveSnapshot(site, true);
    return snap.status;
  }

  async createReservation(
    site: SiteProfile,
    input: CreateReservationRequest
  ): Promise<Reservation> {
    const requestedType: SlotType = input.vehicleType ?? "standard";

    if (this.shouldUseLocalOverlay()) {
      return this.overlayMutex.runExclusive(async () => {
        const snap = await this.getEffectiveSnapshot(site, true);
        const freeSlot = selectAvailableSlotByType(snap.slots, input, site.name);

        const id = `REWE-OL-${this.overlaySeq++}`;
        const createdAt = new Date().toISOString();
        const shareableLink = `${this.baseUrl}/api/v1/parking/reservations/${encodeURIComponent(
          id
        )}`;

        const detailed: DetailedReservation = {
          id,
          localizador: id,
          titular: input.guestName,
          guestName: input.guestName,
          guestEmail: input.guestEmail,
          vehicleType: requestedType,
          slotCode: freeSlot.code,
          plazaAsignada: freeSlot.code,
          startTime: input.startTime,
          endTime: input.endTime,
          matriculas: input.licensePlate ? [input.licensePlate] : [],
          observaciones: input.notes,
          status: "confirmed",
          shareableLink,
          createdAt,
          source: "local-overlay",
        };

        this.liveOverlayReservations.set(id, {
          siteId: site.id,
          reservation: detailed,
        });

        return {
          id,
          guestName: input.guestName,
          guestEmail: input.guestEmail,
          ...(input.licensePlate ? { licensePlate: input.licensePlate } : {}),
          vehicleType: requestedType,
          slotCode: freeSlot.code,
          startTime: input.startTime,
          endTime: input.endTime,
          status: "confirmed",
          shareableLink,
          createdAt,
          source: "local-overlay",
        };
      });
    }

    const portalUrl = this.resolvePortalUrl(site);

    return this.browserManager.runWithAuthenticatedPage(
      site,
      portalUrl,
      async (page, session) => {
        const fresh = await this.reader.scrapePortal(page, site, session);
        let freeSlot: ParkingSlot;
        try {
          freeSlot = selectAvailableSlotByType(fresh.slots, input, site.name);
        } catch (err) {
          this.cache.set(site.id, fresh);
          throw err;
        }

        const created = await this.reader.createReservationViaUi(
          page,
          site,
          input,
          freeSlot.code,
          session
        );

        this.cache.invalidate(site.id);

        const createdAt = new Date().toISOString();
        const shareableLink = `${this.baseUrl}/api/v1/parking/reservations/${encodeURIComponent(
          created.localizador
        )}`;

        const detailed: DetailedReservation = {
          id: created.localizador,
          localizador: created.localizador,
          titular: input.guestName,
          guestName: input.guestName,
          guestEmail: input.guestEmail,
          vehicleType: requestedType,
          slotCode: created.slotCode,
          plazaAsignada: created.slotCode,
          startTime: input.startTime,
          endTime: input.endTime,
          matriculas: input.licensePlate ? [input.licensePlate] : [],
          observaciones: input.notes,
          status: "confirmed",
          shareableLink,
          createdAt,
          source: "portal",
        };

        this.reservationsById.set(detailed.id, {
          siteId: site.id,
          reservation: detailed,
          idPas: created.idPas,
          idResList: created.idResList,
        });

        return {
          id: detailed.id,
          guestName: input.guestName,
          guestEmail: input.guestEmail,
          ...(input.licensePlate ? { licensePlate: input.licensePlate } : {}),
          vehicleType: requestedType,
          slotCode: created.slotCode,
          startTime: input.startTime,
          endTime: input.endTime,
          status: "confirmed",
          shareableLink,
          createdAt,
          source: "portal",
        };
      }
    );
  }

  async getReservation(site: SiteProfile, id: string): Promise<Reservation | null> {
    const nowMs = this.nowFn();
    const overlay = this.liveOverlayReservations.get(id);
    if (overlay && overlay.siteId === site.id) {
      const r = overlay.reservation;
      const classified = classifyEquinsaReservation(
        { status: r.status, startTime: r.startTime, endTime: r.endTime },
        nowMs
      );
      return {
        id: r.id,
        guestName: r.guestName,
        guestEmail: r.guestEmail,
        ...(r.matriculas[0] ? { licensePlate: r.matriculas[0] } : {}),
        slotCode: r.slotCode,
        startTime: r.startTime,
        endTime: r.endTime,
        status: classified.status,
        shareableLink: r.shareableLink,
        createdAt: r.createdAt,
        source: r.source,
      };
    }

    const stored = this.reservationsById.get(id);
    if (stored && stored.siteId === site.id) {
      const r = stored.reservation;
      const classified = classifyEquinsaReservation(
        { status: r.status, startTime: r.startTime, endTime: r.endTime },
        nowMs
      );
      return {
        id: r.id,
        guestName: r.guestName,
        guestEmail: r.guestEmail,
        ...(r.matriculas[0] ? { licensePlate: r.matriculas[0] } : {}),
        slotCode: r.slotCode,
        startTime: r.startTime,
        endTime: r.endTime,
        status: classified.status,
        shareableLink: r.shareableLink,
        createdAt: r.createdAt,
        source: r.source,
      };
    }

    const snap = await this.getRawSnapshot(site, false);
    const found = snap.reservations.find(
      (r) => r.localizador === id || r.id === id
    );
    if (!found) {
      return null;
    }

    const emailMatch = found.observaciones?.match(/Email:\s*([^\s|]+)/i);
    const slotCode = found.plazaAsignada ?? `${site.slotPrefix}01`;
    const startTime = found.fechaInicio ?? new Date(nowMs).toISOString();
    const endTime = found.fechaFin ?? new Date(nowMs).toISOString();
    const classified = classifyEquinsaReservation(
      { status: found.status, startTime, endTime },
      nowMs
    );

    const detailed: DetailedReservation = {
      id: found.localizador,
      localizador: found.localizador,
      titular: found.titular,
      guestName: found.titular,
      guestEmail: emailMatch?.[1] ?? "visitor@rewe-parking.local",
      slotCode,
      plazaAsignada: slotCode,
      startTime,
      endTime,
      matriculas: found.matriculas,
      fechaUso: found.fechaUso,
      observaciones: found.observaciones,
      status: classified.status,
      tab: classified.tab,
      shareableLink: `${this.baseUrl}/api/v1/parking/reservations/${encodeURIComponent(
        found.localizador
      )}`,
      createdAt: new Date(nowMs).toISOString(),
      source: "portal",
    };

    this.reservationsById.set(id, {
      siteId: site.id,
      reservation: detailed,
    });

    return {
      id: detailed.id,
      guestName: detailed.guestName,
      guestEmail: detailed.guestEmail,
      ...(detailed.matriculas[0] ? { licensePlate: detailed.matriculas[0] } : {}),
      slotCode: detailed.slotCode,
      startTime: detailed.startTime,
      endTime: detailed.endTime,
      status: detailed.status,
      shareableLink: detailed.shareableLink,
      createdAt: detailed.createdAt,
      source: "portal",
    };
  }

  async cancelReservation(
    site: SiteProfile,
    id: string
  ): Promise<Reservation | null> {
    if (this.shouldUseLocalOverlay()) {
      return this.overlayMutex.runExclusive(async () => {
        const overlay = this.liveOverlayReservations.get(id);
        if (overlay && overlay.siteId === site.id) {
          const cancelled: DetailedReservation = {
            ...overlay.reservation,
            status: "cancelled",
          };
          this.liveOverlayReservations.set(id, {
            siteId: site.id,
            reservation: cancelled,
          });
          return {
            id: cancelled.id,
            guestName: cancelled.guestName,
            guestEmail: cancelled.guestEmail,
            ...(cancelled.matriculas[0]
              ? { licensePlate: cancelled.matriculas[0] }
              : {}),
            slotCode: cancelled.slotCode,
            startTime: cancelled.startTime,
            endTime: cancelled.endTime,
            status: "cancelled",
            shareableLink: cancelled.shareableLink,
            createdAt: cancelled.createdAt,
            source: "local-overlay",
          };
        }

        const existingPortal = await this.getReservation(site, id);
        if (existingPortal) {
          throw new ApiError(
            403,
            "LIVE_WRITES_DISABLED",
            `Cannot cancel live Equinsa reservation '${id}' while ALLOW_LIVE_WRITES=false`
          );
        }
        return null;
      });
    }

    const existing = await this.getReservation(site, id);
    if (!existing) {
      return null;
    }

    const storedRecord = this.reservationsById.get(id);
    const portalUrl = this.resolvePortalUrl(site);
    await this.browserManager.runWithAuthenticatedPage(
      site,
      portalUrl,
      async (page, session) => {
        const deleted = await this.reader.cancelReservationViaUi(
          page,
          site,
          id,
          session,
          storedRecord
            ? {
                idPas: storedRecord.idPas,
                idResList: storedRecord.idResList,
              }
            : undefined
        );
        if (!deleted && existing.status !== "cancelled") {
          throw new ApiError(
            404,
            "RESERVATION_NOT_FOUND",
            `Reservation '${id}' not found on portal`
          );
        }
      }
    );

    this.cache.invalidate(site.id);

    if (storedRecord) {
      this.reservationsById.set(id, {
        ...storedRecord,
        reservation: { ...storedRecord.reservation, status: "cancelled" },
      });
    }

    return {
      ...existing,
      status: "cancelled",
    };
  }

  async close(): Promise<void> {
    this.cache.clear();
    await this.browserManager.close();
  }
}
