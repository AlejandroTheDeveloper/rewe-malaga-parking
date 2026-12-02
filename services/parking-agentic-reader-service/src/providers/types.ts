import type { SiteProfile } from "../sites/types.js";
import type {
  CreateReservationRequest,
  DetailedReservation,
  EquinsaPass,
  ParkingSlot,
  ParkingStatsResponse,
  ParkingStatus,
  Reservation,
  ReservationTabFilter,
  SlotStatus,
} from "../types.js";

export interface ReadOptions {
  refresh?: boolean;
}

export interface SlotsReadOptions extends ReadOptions {
  status?: SlotStatus;
}

export interface PassesReadOptions extends ReadOptions {
  query?: string;
}

export interface ReservationsReadOptions extends ReadOptions {
  tab?: ReservationTabFilter;
  query?: string;
}

export interface ParkingReaderProvider {
  readonly mode: "mock" | "simulator" | "live";
  getStatus(site: SiteProfile, options?: ReadOptions): Promise<ParkingStatus>;
  getStats(site: SiteProfile, options?: ReadOptions): Promise<ParkingStatsResponse>;
  getSlots(site: SiteProfile, options?: SlotsReadOptions): Promise<ParkingSlot[]>;
  getPasses(site: SiteProfile, options?: PassesReadOptions): Promise<EquinsaPass[]>;
  getDetailedReservations(
    site: SiteProfile,
    options?: ReservationsReadOptions
  ): Promise<DetailedReservation[]>;
  refresh(site: SiteProfile): Promise<ParkingStatus>;
  createReservation(
    site: SiteProfile,
    input: CreateReservationRequest
  ): Promise<Reservation>;
  getReservation(site: SiteProfile, id: string): Promise<Reservation | null>;
  cancelReservation(site: SiteProfile, id: string): Promise<Reservation | null>;
  close(): Promise<void>;
}
