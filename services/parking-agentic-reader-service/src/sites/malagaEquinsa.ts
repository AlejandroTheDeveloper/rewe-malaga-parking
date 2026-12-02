import type { SiteProfile } from "./types.js";

export const MALAGA_EQUINSA_SITE: SiteProfile = {
  id: "malaga-equinsa",
  name: "REWE Málaga TechPark PTA (Equinsa Parking)",
  location: "Málaga TechPark PTA, Spain",
  tenant: "REWE",
  passType: "I+D6 - PTA I+D6",
  portalType: "equinsa",
  totalSlots: 23,
  slotPrefix: "PTA-",
  floors: [-1],
  electricSlots: ["PTA-01", "PTA-02"],
  disabledSlots: ["PTA-03"],
  maintenanceSlots: [],
  selectors: {
    loginUsername: 'input[type="email"], input[name="username"], input[name="email"], #username',
    loginPassword: 'input[type="password"], input[name="password"], #password',
    loginSubmit:
      'button:has-text("Ingresar"), button[type="submit"], input[type="submit"], button:has-text("Entrar"), button:has-text("Iniciar")',
    authenticatedIndicator:
      '.v-navigation-drawer, [data-testid="equinsa-app"], #equinsa-app, nav:has-text("Pases")',
    passesTab:
      '.v-navigation-drawer .v-list-item:has-text("Pases"), [data-tab="pases"], button:has-text("Pases"), a:has-text("Pases")',
    passesTableRows:
      '#passes-table tbody tr, [data-testid="passes-table"] tbody tr, table[data-view="pases"] tbody tr, .v-data-table table tbody tr',
    reservationsTab:
      '.v-navigation-drawer .v-list-item:has-text("Reservas"), [data-tab="reservas"], button:has-text("Reservas"), a:has-text("Reservas")',
    reservationsTodayTab:
      '.v-tab:has-text("PARA HOY"), [data-subtab="today"], button:has-text("PARA HOY"), a:has-text("PARA HOY")',
    reservationsTableRows:
      '#reservations-table tbody tr, [data-testid="reservations-table"] tbody tr, table[data-view="reservas"] tbody tr, .v-data-table table tbody tr',
    addReservationButton:
      '[data-testid="add-reservation-btn"], button:has(.mdi-plus), button:has-text("Añadir reserva"), button:has-text("Nueva Reserva")',
    reservationModal:
      '.v-dialog--active, [data-testid="reservation-modal"], #reservation-modal, .modal[open], dialog[open]',
    fieldGuestName: 'input[name="titular"], input[name="guestName"], #field-titular',
    fieldStartTime: 'input[name="fechaInicio"], input[name="startTime"], #field-fecha-inicio',
    fieldEndTime: 'input[name="fechaFin"], input[name="endTime"], #field-fecha-fin',
    fieldLicensePlate: 'input[name="matriculas"], input[name="licensePlate"], #field-matriculas',
    fieldSlotCode: 'select[name="plazaAsignada"], input[name="plazaAsignada"], #field-plaza',
    fieldNotes: 'textarea[name="observaciones"], input[name="observaciones"], #field-observaciones',
    submitReservationButton:
      '[data-testid="submit-reservation-btn"], .v-dialog--active button:has-text("Guardar"), button[type="submit"]:has-text("Guardar"), button:has-text("Guardar reserva")',
    cancelReservationButton:
      '[data-action="delete-reservation"], button:has(.mdi-delete), button:has-text("Eliminar"), button:has-text("Cancelar")',
  },
  aiHints:
    "Equinsa Parking v2024.11.14 Vuetify SPA portal for tenant REWE at Málaga TechPark PTA (id_empinq=33, platot=23). " +
    "Employee passes live in /panel/pases and /api/base_datos/pas where id_estpre=3 ('Presente') means parked, 2='En paso', 1='Ausente', 0='Indefinido'. " +
    "Visitor reservations live in /panel/reservas -> PARA HOY and /api/base_datos/res with loc (Localizador), Titular, and plaasi (Plaza asignada).",
};
