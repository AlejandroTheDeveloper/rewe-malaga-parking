import type { SiteProfile } from "../sites/types.js";
import type {
  ParkingSlot,
  ParkingStatus,
  PresenceState,
  SlotStatus,
  SlotType,
} from "../types.js";

export interface ScrapedPass {
  id?: string;
  nombre: string;
  email?: string;
  tipoDePase?: string;
  estadoPresencia: PresenceState;
  ultimoMovimiento?: string;
  inicioValidez?: string;
  finValidez?: string;
  numeroPlaza?: string;
  matriculas: string[];
}

export interface ScrapedReservation {
  id?: string;
  localizador: string;
  titular: string;
  fechaInicio?: string;
  fechaFin?: string;
  plazaAsignada?: string;
  matriculas: string[];
  fechaUso?: string;
  observaciones?: string;
  status?: "confirmed" | "cancelled" | "expired";
  tab?: "today" | "upcoming" | "expired";
}

export interface SlotBuildOverrides {
  totalSlotsOverride?: number;
  occupiedCountOverride?: number;
  reservedCountOverride?: number;
}

export function formatSlotCode(prefix: string, indexOneBased: number): string {
  const padded = String(indexOneBased).padStart(2, "0");
  return `${prefix}${padded}`;
}

export function buildSlotsAndStatus(
  site: SiteProfile,
  passes: ScrapedPass[],
  reservations: ScrapedReservation[],
  timestamp = new Date().toISOString(),
  overrides?: SlotBuildOverrides
): { slots: ParkingSlot[]; status: ParkingStatus } {
  const totalSlots = Math.max(
    1,
    overrides?.totalSlotsOverride ?? site.totalSlots
  );
  const electricSet = new Set(
    (site.electricSlots ?? []).map((s) => s.toUpperCase())
  );
  const disabledSet = new Set(
    (site.disabledSlots ?? []).map((s) => s.toUpperCase())
  );
  const maintenanceSet = new Set(
    (site.maintenanceSlots ?? []).map((s) => s.toUpperCase())
  );
  const floors = site.floors.length > 0 ? site.floors : [-1];

  const slots: ParkingSlot[] = [];
  const byCode = new Map<string, ParkingSlot>();

  for (let i = 1; i <= totalSlots; i++) {
    const code = formatSlotCode(site.slotPrefix, i);
    const upper = code.toUpperCase();
    let type: SlotType = "standard";
    if (electricSet.has(upper)) type = "electric";
    else if (disabledSet.has(upper)) type = "disabled";

    const status: SlotStatus = maintenanceSet.has(upper)
      ? "maintenance"
      : "available";

    const slot: ParkingSlot = {
      id: `${site.id}:${code}`,
      code,
      floor: floors[(i - 1) % floors.length],
      type,
      status,
    };
    slots.push(slot);
    byCode.set(upper, slot);
  }

  const assignNextAvailable = (newStatus: SlotStatus): boolean => {
    const free = slots.find((s) => s.status === "available");
    if (free) {
      free.status = newStatus;
      return true;
    }
    return false;
  };

  let assignedOccupied = 0;
  for (const pass of passes) {
    if (pass.estadoPresencia !== "Presente") continue;
    const requestedCode = pass.numeroPlaza?.trim().toUpperCase();
    const target = requestedCode ? byCode.get(requestedCode) : undefined;
    if (target && target.status === "available") {
      target.status = "occupied";
      assignedOccupied++;
    } else if (assignNextAvailable("occupied")) {
      assignedOccupied++;
    }
  }

  if (
    typeof overrides?.occupiedCountOverride === "number" &&
    overrides.occupiedCountOverride > assignedOccupied
  ) {
    const needed = overrides.occupiedCountOverride - assignedOccupied;
    for (let i = 0; i < needed; i++) {
      assignNextAvailable("occupied");
    }
  }

  let assignedReserved = 0;
  for (const res of reservations) {
    if (res.status === "cancelled" || res.status === "expired") continue;
    if (res.tab && res.tab !== "today") continue;
    const requestedCode = res.plazaAsignada?.trim().toUpperCase();
    const target = requestedCode ? byCode.get(requestedCode) : undefined;
    if (target && target.status === "available") {
      target.status = "reserved";
      assignedReserved++;
    } else if (assignNextAvailable("reserved")) {
      assignedReserved++;
    }
  }

  if (
    typeof overrides?.reservedCountOverride === "number" &&
    overrides.reservedCountOverride > assignedReserved
  ) {
    const needed = overrides.reservedCountOverride - assignedReserved;
    for (let i = 0; i < needed; i++) {
      assignNextAvailable("reserved");
    }
  }

  const occupiedSlots = slots.filter((s) => s.status === "occupied").length;
  const reservedSlots = slots.filter((s) => s.status === "reserved").length;
  const availableSlots = slots.filter((s) => s.status === "available").length;

  return {
    slots,
    status: {
      totalSlots: slots.length,
      availableSlots,
      occupiedSlots,
      reservedSlots,
      isFull: availableSlots === 0,
      lastUpdated: timestamp,
    },
  };
}
