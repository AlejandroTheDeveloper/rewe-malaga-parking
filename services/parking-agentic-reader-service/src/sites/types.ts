export type PortalType = "equinsa" | "generic";

export interface SiteSelectors {
  loginUsername?: string;
  loginPassword?: string;
  loginSubmit?: string;
  authenticatedIndicator?: string;
  passesTab?: string;
  passesTableRows?: string;
  reservationsTab?: string;
  reservationsTodayTab?: string;
  reservationsTableRows?: string;
  addReservationButton?: string;
  reservationModal?: string;
  fieldGuestName?: string;
  fieldStartTime?: string;
  fieldEndTime?: string;
  fieldLicensePlate?: string;
  fieldSlotCode?: string;
  fieldNotes?: string;
  submitReservationButton?: string;
  cancelReservationButton?: string;
}

export interface SiteProfile {
  id: string;
  name: string;
  location: string;
  tenant: string;
  passType?: string;
  portalType: PortalType;
  portalUrl?: string;
  totalSlots: number;
  slotPrefix: string;
  floors: number[];
  electricSlots?: string[];
  disabledSlots?: string[];
  maintenanceSlots?: string[];
  selectors: SiteSelectors;
  aiHints?: string;
}

export interface PublicSiteInfo {
  id: string;
  name: string;
  location: string;
  tenant: string;
  passType?: string;
  portalType: PortalType;
  totalSlots: number;
  slotPrefix: string;
  floors: number[];
  isDefault: boolean;
}
