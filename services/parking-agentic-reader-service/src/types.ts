export type SlotType = "standard" | "electric" | "disabled";

export type SlotStatus = "available" | "occupied" | "reserved" | "maintenance";

export type ReservationStatus = "confirmed" | "cancelled" | "expired";

export type PresenceState = "Presente" | "Ausente" | "En paso" | "Indefinido";

export interface SlotCountsSummary {
  total: number;
  available: {
    total: number;
    standard: number;
    electric: number;
    disabled: number;
  };
}

export interface ParkingStatus {
  totalSlots: number;
  availableSlots: number;
  occupiedSlots: number;
  reservedSlots: number;
  isFull: boolean;
  lastUpdated: string;
  slotCounts?: SlotCountsSummary;
}

export interface ParkingSlot {
  id: string;
  code: string;
  floor: number;
  type: SlotType;
  status: SlotStatus;
}

export interface CreateReservationRequest {
  guestName: string;
  guestEmail: string;
  licensePlate?: string;
  vehicleType?: SlotType;
  startTime: string;
  endTime: string;
  requestedBy?: string;
  notes?: string;
}

export interface Reservation {
  id: string;
  guestName: string;
  guestEmail: string;
  licensePlate?: string;
  vehicleType?: SlotType;
  slotCode: string;
  startTime: string;
  endTime: string;
  status: ReservationStatus;
  shareableLink: string;
  createdAt: string;
  source?: "portal" | "local-overlay" | "mock";
}

export interface EquinsaPass {
  id: string;
  nombre: string;
  email?: string;
  tipoDePase: string;
  estadoPresencia: PresenceState;
  ultimoMovimiento?: string;
  inicioValidez?: string;
  finValidez?: string;
  numeroPlaza?: string;
  matriculas: string[];
}

export interface DetailedReservation {
  id: string;
  localizador: string;
  titular: string;
  guestName: string;
  guestEmail: string;
  vehicleType?: SlotType;
  slotCode: string;
  plazaAsignada: string;
  startTime: string;
  endTime: string;
  matriculas: string[];
  fechaUso?: string;
  observaciones?: string;
  status: ReservationStatus;
  tab?: "today" | "upcoming" | "expired";
  shareableLink: string;
  createdAt: string;
  source?: "portal" | "local-overlay" | "mock";
}

export interface ParkingStatsResponse {
  totalSlots: number;
  occupiedSlots: number;
  reservedSlots: number;
  availableSlots: number;
  isFull: boolean;
  slotCounts?: SlotCountsSummary;
  totalPasses: number;
  accessesToday: number;
  incidentsToday: number;
  tenant: string;
  portalAccount: string;
  mode: ReaderMode;
  allowLiveWrites: boolean;
  extractionMethod:
    | "equinsa-api"
    | "deterministic"
    | "gemini"
    | "heuristic"
    | "mock";
  lastUpdated: string;
}

export interface CancelReservationResponse {
  status: "cancelled";
  reservation: Reservation;
}

export interface HealthResponse {
  status: "ok";
  timestamp: string;
}

export type ReaderMode = "mock" | "simulator" | "live";

export type ReservationTabFilter = "today" | "upcoming" | "expired" | "all";

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: unknown
  ) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}
