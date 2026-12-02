export type PortalMode = 'mock' | 'reader' | 'live' | 'simulator';
export type UserRole = 'admin' | 'user';
export type VehicleType = 'standard' | 'electric' | 'disabled' | 'ev' | 'pmr';

export interface SiteSummary {
  id: string;
  name: string;
  location?: string;
  tenant?: string;
  totalSlots?: number;
}

export interface SlotCountsSummary {
  total: number;
  available: {
    total: number;
    standard: number;
    electric: number;
    disabled: number;
  };
  evAvailable?: number;
  evTotal?: number;
  disabledAvailable?: number;
  disabledTotal?: number;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthUser | null;
  demoSwitchEnabled: boolean;
  firebaseAuthEnabled?: boolean;
}

export interface ParkingStatus {
  totalSpots: number;
  occupiedByEmployees: number;
  reservedForVisitorsToday: number;
  availableSpots: number;
  occupancyPercent: number;
  isFull?: boolean;
  lastSyncedAt: string;
  mode: PortalMode;
  extractionMethod?: string;
  portalAccount?: string | null;
  tenant: string;
  activeSiteId?: string;
  siteName?: string;
  sites?: SiteSummary[];
  totalPasses?: number;
  accessesToday?: number;
  incidentsToday?: number;
  allowLiveWrites?: boolean;
  evAvailable?: number;
  evTotal?: number;
  disabledAvailable?: number;
  disabledTotal?: number;
  slotCounts?: SlotCountsSummary;
}

export interface NotificationConfig {
  enabled: boolean;
  notifyOnFull: boolean;
  notifyOnAvailableAgain: boolean;
  cooldownMinutes: number;
  teams: {
    enabled: boolean;
    webhookUrl: string;
  };
  email: {
    enabled: boolean;
    recipients: string[];
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
    smtpUser: string;
    smtpPassword?: string;
    hasSmtpPassword?: boolean;
    fromAddress: string;
  };
}

export type NotificationEventType = 'garage_full' | 'spots_reopened' | 'test';
export type NotificationChannel = 'teams' | 'email';
export type NotificationDeliveryStatus = 'sent' | 'dry-run' | 'failed';

export interface NotificationLogEntry {
  id: string;
  timestamp: string;
  event: NotificationEventType | string;
  channel: NotificationChannel;
  status: NotificationDeliveryStatus;
  summary: string;
  details?: string;
}

export type PresenceStatus = 'Presente' | 'Ausente' | 'En paso' | 'Indefinido';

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
  vehicleType?: VehicleType;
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
  vehicleType?: VehicleType;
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
  vehicleType?: VehicleType;
}
