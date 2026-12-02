import {
  classifyEquinsaReservation,
  toEquinsaPass,
} from "../agent/equinsaReader.js";
import {
  buildSlotsAndStatus,
  type ScrapedPass,
} from "../agent/slotBuilder.js";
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

interface SiteMockState {
  passes: ScrapedPass[];
  reservations: Map<string, DetailedReservation>;
  nextSeq: number;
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

function createInitialPasses(): ScrapedPass[] {
  return [
    {
      id: "8704",
      nombre: "Ajinkya Chudiwal",
      email: "ajinkya.chudiwal@rewe-group.com",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Presente",
      ultimoMovimiento: "01-12-2026 08:42",
      numeroPlaza: "PTA-04",
      matriculas: ["2706NCH"],
    },
    {
      id: "8430",
      nombre: "Jonas Hummel",
      email: "jonas.hummel@rewe-group.com",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Presente",
      ultimoMovimiento: "01-12-2026 09:05",
      numeroPlaza: "PTA-05",
      matriculas: ["FSI727"],
    },
    {
      id: "8431",
      nombre: "José Antonio García Muñoz",
      email: "joseantonio.garciamunoz@rewe-group.com",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Presente",
      ultimoMovimiento: "01-12-2026 09:15",
      numeroPlaza: "PTA-06",
      matriculas: ["0626LTR"],
    },
    {
      id: "8432",
      nombre: "Christian Ramones",
      email: "christian.ramones@rewe-group.com",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Indefinido",
      numeroPlaza: "PTA-07",
      matriculas: ["5741NJM"],
    },
    {
      id: "8433",
      nombre: "Ronja Horns",
      email: "ronja.horns@rewe-group.com",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Indefinido",
      numeroPlaza: "PTA-08",
      matriculas: ["6950NJH"],
    },
    {
      id: "8518",
      nombre: "German Zambrana Ruiz",
      email: "german.zambrana@rewe-group.com",
      tipoDePase: "I+D6 - PTA I+D6",
      estadoPresencia: "Indefinido",
      numeroPlaza: "PTA-09",
      matriculas: ["9711FYM"],
    },
  ];
}

export class MockParkingProvider implements ParkingReaderProvider {
  readonly mode = "mock" as const;
  private readonly siteStates = new Map<string, SiteMockState>();
  private readonly cache: TtlCache<{ status: ParkingStatus; slots: ParkingSlot[] }>;
  private readonly mutex = new Mutex();
  private readonly baseUrl: string;
  private readonly portalAccount: string;

  constructor(options?: {
    cacheTtlMs?: number;
    baseUrl?: string;
    portalAccount?: string;
  }) {
    this.cache = new TtlCache(options?.cacheTtlMs ?? 15000);
    this.baseUrl = options?.baseUrl ?? "http://localhost:4001";
    this.portalAccount = options?.portalAccount ?? "Youssef.Ayad@rewe-group.com";
  }

  private getOrCreateState(site: SiteProfile): SiteMockState {
    let state = this.siteStates.get(site.id);
    if (!state) {
      const todayIsoStart = new Date().toISOString().slice(0, 10) + "T00:00:00Z";
      const todayIsoEnd = new Date().toISOString().slice(0, 10) + "T23:59:59Z";
      const seedId = "REWE-1001";
      const seedSlot = `${site.slotPrefix}10`;
      const reservations = new Map<string, DetailedReservation>();
      reservations.set(seedId, {
        id: seedId,
        localizador: seedId,
        titular: "María López",
        guestName: "María López",
        guestEmail: "maria.lopez@partner.example",
        slotCode: seedSlot,
        plazaAsignada: seedSlot,
        startTime: todayIsoStart,
        endTime: todayIsoEnd,
        matriculas: ["4821KLP"],
        observaciones: "Visita REWE Digital",
        status: "confirmed",
        shareableLink: `${this.baseUrl}/api/v1/parking/reservations/${seedId}`,
        createdAt: new Date().toISOString(),
        source: "mock",
      });

      state = {
        passes: site.id === "malaga-equinsa" ? createInitialPasses() : [],
        reservations,
        nextSeq: 1002,
      };
      this.siteStates.set(site.id, state);
    }
    return state;
  }

  private computeSnapshot(site: SiteProfile): {
    status: ParkingStatus;
    slots: ParkingSlot[];
  } {
    const state = this.getOrCreateState(site);
    const activeReservations = Array.from(state.reservations.values())
      .filter((r) => r.status === "confirmed")
      .map((r) => ({
        localizador: r.localizador,
        titular: r.titular,
        plazaAsignada: r.plazaAsignada,
        matriculas: r.matriculas,
        status: r.status,
      }));

    const built = buildSlotsAndStatus(site, state.passes, activeReservations);
    return {
      slots: built.slots,
      status: {
        ...built.status,
        slotCounts: computeSlotCounts(built.slots),
      },
    };
  }

  async getStatus(site: SiteProfile, options?: ReadOptions): Promise<ParkingStatus> {
    if (!options?.refresh) {
      const cached = this.cache.get(site.id);
      if (cached) return cached.status;
    }
    const snap = this.computeSnapshot(site);
    this.cache.set(site.id, snap);
    return snap.status;
  }

  async getStats(
    site: SiteProfile,
    options?: ReadOptions
  ): Promise<ParkingStatsResponse> {
    const status = await this.getStatus(site, options);
    const state = this.getOrCreateState(site);
    return {
      ...status,
      totalPasses: state.passes.length,
      accessesToday: 12,
      incidentsToday: 0,
      tenant: site.tenant,
      portalAccount: this.portalAccount,
      mode: this.mode,
      allowLiveWrites: true,
      extractionMethod: "mock",
    };
  }

  async getSlots(
    site: SiteProfile,
    options?: SlotsReadOptions
  ): Promise<ParkingSlot[]> {
    let snap = !options?.refresh ? this.cache.get(site.id) : undefined;
    if (!snap) {
      snap = this.computeSnapshot(site);
      this.cache.set(site.id, snap);
    }
    if (options?.status) {
      return snap.slots.filter((s) => s.status === options.status);
    }
    return snap.slots;
  }

  async getPasses(
    site: SiteProfile,
    options?: PassesReadOptions
  ): Promise<EquinsaPass[]> {
    const state = this.getOrCreateState(site);
    let list = state.passes.map((p, i) => toEquinsaPass(p, i));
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
    const state = this.getOrCreateState(site);
    const nowMs = Date.now();
    let list = Array.from(state.reservations.values()).map((r) => {
      const classified = classifyEquinsaReservation(
        { status: r.status, startTime: r.startTime, endTime: r.endTime },
        nowMs
      );
      return {
        ...r,
        status: classified.status,
        tab: classified.tab,
      };
    });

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
    return this.getStatus(site, { refresh: true });
  }

  async createReservation(
    site: SiteProfile,
    input: CreateReservationRequest
  ): Promise<Reservation> {
    return this.mutex.runExclusive(async () => {
      const state = this.getOrCreateState(site);
      const snap = this.computeSnapshot(site);
      const requestedType: SlotType = input.vehicleType ?? "standard";
      const freeSlot = selectAvailableSlotByType(snap.slots, input, site.name);

      const id = `REWE-${state.nextSeq++}`;
      const createdAt = new Date().toISOString();
      const shareableLink = `${this.baseUrl}/api/v1/parking/reservations/${id}`;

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
        source: "mock",
      };

      state.reservations.set(id, detailed);
      this.cache.invalidate(site.id);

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
        source: "mock",
      };
    });
  }

  async getReservation(site: SiteProfile, id: string): Promise<Reservation | null> {
    const state = this.getOrCreateState(site);
    const r = state.reservations.get(id);
    if (!r) return null;
    return {
      id: r.id,
      guestName: r.guestName,
      guestEmail: r.guestEmail,
      ...(r.matriculas[0] ? { licensePlate: r.matriculas[0] } : {}),
      ...(r.vehicleType ? { vehicleType: r.vehicleType } : {}),
      slotCode: r.slotCode,
      startTime: r.startTime,
      endTime: r.endTime,
      status: r.status,
      shareableLink: r.shareableLink,
      createdAt: r.createdAt,
      source: r.source,
    };
  }

  async cancelReservation(
    site: SiteProfile,
    id: string
  ): Promise<Reservation | null> {
    return this.mutex.runExclusive(async () => {
      const state = this.getOrCreateState(site);
      const existing = state.reservations.get(id);
      if (!existing) return null;

      const updated: DetailedReservation = {
        ...existing,
        status: "cancelled",
      };
      state.reservations.set(id, updated);
      this.cache.invalidate(site.id);

      return {
        id: updated.id,
        guestName: updated.guestName,
        guestEmail: updated.guestEmail,
        ...(updated.matriculas[0] ? { licensePlate: updated.matriculas[0] } : {}),
        ...(updated.vehicleType ? { vehicleType: updated.vehicleType } : {}),
        slotCode: updated.slotCode,
        startTime: updated.startTime,
        endTime: updated.endTime,
        status: "cancelled",
        shareableLink: updated.shareableLink,
        createdAt: updated.createdAt,
        source: updated.source,
      };
    });
  }

  async close(): Promise<void> {
    this.cache.clear();
  }
}
