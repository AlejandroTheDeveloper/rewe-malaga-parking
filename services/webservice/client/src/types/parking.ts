export type PortalMode = 'mock' | 'live';

export interface ParkingStatus {
  totalSpots: number;
  occupiedByEmployees: number;
  reservedForVisitorsToday: number;
  availableSpots: number;
  occupancyPercent: number;
  lastSyncedAt: string;
  mode: PortalMode;
  portalAccount: string;
  tenant: string;
}

export type PresenceStatus = 'Presente' | 'Indefinido';

export interface EmployeePass {
  id: string;
  nombre: string;
  tipoDePase: string;
  estadoPresencia: PresenceStatus;
  ultimoMovimiento: string | null;
  inicioValidez: string;
  finValidez: string;
  numeroPlaza: string | null;
  matriculas: string[];
}

export type ReservationStatus = 'active' | 'upcoming' | 'expired';
export type ReservationTab = 'today' | 'upcoming' | 'expired' | 'all';

export interface Reservation {
  id: string;
  localizador: string;
  titular: string;
  fechaInicio: string;
  fechaFin: string;
  plazaAsignada: string;
  matriculas: string[];
  fechaUso: string | null;
  observaciones?: string;
  status: ReservationStatus;
}

export type InviteStatus = 'pending' | 'redeemed' | 'expired' | 'revoked';

export interface VisitorInvite {
  token: string;
  hostName: string;
  visitorName?: string;
  startDate: string;
  durationDays: number;
  endDate: string;
  notes?: string;
  status: InviteStatus;
  createdAt: string;
  redeemedAt?: string;
  reservationId?: string;
  localizador?: string;
  inviteUrl: string;
}

export interface PublicInviteAvailability {
  totalSpots: number;
  availableSpotsForWindow: number;
  canReserve: boolean;
}

export interface PublicInviteLookup {
  valid: boolean;
  reason?: string;
  invite?: VisitorInvite;
  reservation?: Reservation;
  availability?: PublicInviteAvailability;
}

export interface CreateReservationInput {
  titular: string;
  fechaInicio: string;
  fechaFin: string;
  matriculas: string[];
  observaciones?: string;
  plazaAsignada?: string;
}

export interface CreateInviteInput {
  hostName: string;
  visitorName?: string;
  startDate: string;
  durationDays: number;
  notes?: string;
}

export interface RedeemInviteInput {
  visitorName: string;
  matriculas: string[];
  email?: string;
  company?: string;
}
