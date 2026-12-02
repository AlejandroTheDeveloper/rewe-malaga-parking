import { useMemo, useState, type FormEvent } from 'react';
import { Accessibility, Lock, Plus, RefreshCw, Search, Trash2, X, Zap } from 'lucide-react';
import type {
  CreateReservationInput,
  PortalMode,
  Reservation,
  ReservationTab,
} from '../types/parking';
import {
  formatDateTime,
  getDefaultEndDateTimeLocal,
  getDefaultStartDateTimeLocal,
  normalizePlate,
} from '../utils/format';

interface ReservationsTabProps {
  reservations: Reservation[];
  activeTab: ReservationTab;
  loading: boolean;
  mode?: PortalMode;
  allowLiveWrites?: boolean;
  onChangeTab: (tab: ReservationTab) => void;
  onRefresh?: () => Promise<void>;
  onCreateReservation: (input: CreateReservationInput) => Promise<void>;
  onCancelReservation: (id: string) => Promise<void>;
}

type VehicleTypeOption = 'standard' | 'electric' | 'disabled';

const RESERVATION_TABS: { id: ReservationTab; label: string }[] = [
  { id: 'today', label: 'PARA HOY' },
  { id: 'upcoming', label: 'PRÓXIMAS' },
  { id: 'expired', label: 'CADUCADAS' },
  { id: 'all', label: '(TODAS)' },
];

function detectReservationSlotBadge(res: Reservation): 'electric' | 'disabled' | null {
  const spot = (res.plazaAsignada || '').trim().toUpperCase();
  const obs = (res.observaciones || '').toLowerCase();
  const explicitType = (res as Reservation & { vehicleType?: string }).vehicleType;

  if (
    explicitType === 'electric' ||
    spot === 'PTA-01' ||
    spot === 'PTA-02' ||
    /\b(ev|electric|eléctric)\b/.test(obs)
  ) {
    return 'electric';
  }
  if (
    explicitType === 'disabled' ||
    spot === 'PTA-03' ||
    /\b(pmr|accessible|disabled|movilidad)\b/.test(obs)
  ) {
    return 'disabled';
  }
  return null;
}

export function ReservationsTab({
  reservations,
  activeTab,
  loading,
  mode,
  allowLiveWrites,
  onChangeTab,
  onRefresh,
  onCreateReservation,
  onCancelReservation,
}: ReservationsTabProps) {
  const isLive = mode === 'reader' || mode === 'live';
  const [query, setQuery] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  // Add Reservation Modal State
  const [titular, setTitular] = useState('');
  const [vehicleType, setVehicleType] = useState<VehicleTypeOption>('standard');
  const [fechaInicio, setFechaInicio] = useState(getDefaultStartDateTimeLocal());
  const [fechaFin, setFechaFin] = useState(getDefaultEndDateTimeLocal());
  const [plate1, setPlate1] = useState('');
  const [plate2, setPlate2] = useState('');
  const [plazaAsignada, setPlazaAsignada] = useState('');
  const [observaciones, setObservaciones] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return reservations;
    return reservations.filter(
      (r) =>
        r.localizador.toLowerCase().includes(q) ||
        r.titular.toLowerCase().includes(q) ||
        r.plazaAsignada.toLowerCase().includes(q) ||
        (r.observaciones && r.observaciones.toLowerCase().includes(q)) ||
        r.matriculas.some((m) => m.toLowerCase().includes(q))
    );
  }, [reservations, query]);

  const openModal = () => {
    setTitular('');
    setVehicleType('standard');
    setFechaInicio(getDefaultStartDateTimeLocal());
    setFechaFin(getDefaultEndDateTimeLocal());
    setPlate1('');
    setPlate2('');
    setPlazaAsignada('');
    setObservaciones('');
    setFormError(null);
    setModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const plates = [normalizePlate(plate1), normalizePlate(plate2)].filter(Boolean);
    if (!titular.trim()) {
      setFormError('Titular (visitor or host name) is required.');
      return;
    }
    if (plates.length === 0) {
      setFormError('At least one vehicle license plate is required.');
      return;
    }
    if (!fechaInicio || !fechaFin || fechaFin <= fechaInicio) {
      setFormError('End date-time must be after start date-time.');
      return;
    }

    setSubmitting(true);
    try {
      await onCreateReservation({
        titular: titular.trim(),
        fechaInicio: new Date(fechaInicio).toISOString(),
        fechaFin: new Date(fechaFin).toISOString(),
        matriculas: plates,
        plazaAsignada: plazaAsignada.trim() || undefined,
        observaciones: observaciones.trim() || undefined,
        vehicleType,
      } as any);
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to create reservation.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (id: string) => {
    setCancellingId(id);
    try {
      await onCancelReservation(id);
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-4 border-b border-slate-100 px-6 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-rewe-midnight">
                Reservations (Reservas)
              </h2>
              {isLive && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    allowLiveWrites
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-rewe-iceBorder bg-rewe-ice text-rewe-navy'
                  }`}
                >
                  {allowLiveWrites ? (
                    <>
                      <Zap className="h-3 w-3" />
                      Live writes ON
                    </>
                  ) : (
                    <>
                      <Lock className="h-3 w-3" />
                      Read-only sync (local overlay)
                    </>
                  )}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Equinsa Parking visitor bookings synced across portal &amp; self-service links
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search localizador, titular, plate…"
                className="w-full rounded-xl border border-slate-300 bg-white py-1.5 pl-9 pr-3 text-sm text-rewe-midnight placeholder:text-slate-400 focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20 sm:w-64"
              />
            </div>

            {onRefresh && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void onRefresh()}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-rewe-navy shadow-sm transition hover:bg-rewe-ice/50 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh from Portal</span>
              </button>
            )}

            <button
              type="button"
              onClick={openModal}
              className="inline-flex items-center gap-1.5 rounded-full bg-rewe-navy px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-rewe-navyLight"
            >
              <Plus className="h-4 w-4 text-rewe-lime" />
              Add Reservation
            </button>
          </div>
        </div>

        {/* Equinsa Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-200 bg-rewe-surface/70 px-6 pt-2">
          {RESERVATION_TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onChangeTab(tab.id)}
                className={`whitespace-nowrap border-b-2 px-4 py-2.5 text-xs font-bold tracking-wide transition ${
                  isActive
                    ? 'border-rewe-navy text-rewe-navy'
                    : 'border-transparent text-slate-500 hover:text-rewe-navy'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-6 py-3">Localizador</th>
                <th className="px-6 py-3">Titular</th>
                <th className="px-6 py-3">Fecha Inicio / Fin</th>
                <th className="px-6 py-3">Plaza Asignada</th>
                <th className="px-6 py-3">Matrículas</th>
                <th className="px-6 py-3">Observaciones</th>
                <th className="px-6 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-sm text-slate-500">
                    Loading reservations…
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-sm text-slate-500">
                    No reservations found in this view.
                  </td>
                </tr>
              ) : (
                filtered.map((res) => (
                  <tr key={res.id} className="hover:bg-slate-50/70">
                    <td className="whitespace-nowrap px-6 py-3.5">
                      <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs font-bold text-slate-900">
                        {res.localizador}
                      </span>
                    </td>
                    <td className="px-6 py-3.5">
                      <div className="font-medium text-slate-900">{res.titular}</div>
                      <span
                        className={`mt-0.5 inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${
                          res.status === 'active'
                            ? 'bg-emerald-50 text-emerald-700'
                            : res.status === 'upcoming'
                              ? 'bg-blue-50 text-blue-700'
                              : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {res.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5 tabular-nums text-xs text-slate-700">
                      <div>Start: {formatDateTime(res.fechaInicio)}</div>
                      <div className="text-slate-500">End: {formatDateTime(res.fechaFin)}</div>
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-md bg-rewe-ice px-2.5 py-1 font-mono text-xs font-bold text-rewe-navy">
                          {res.plazaAsignada || 'Auto'}
                        </span>
                        {detectReservationSlotBadge(res) === 'electric' && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                            <Zap className="h-3 w-3" />
                            EV
                          </span>
                        )}
                        {detectReservationSlotBadge(res) === 'disabled' && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-700">
                            <Accessibility className="h-3 w-3" />
                            PMR
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-3.5">
                      <div className="flex flex-wrap gap-1.5">
                        {res.matriculas.map((plate) => (
                          <span key={plate} className="plate-chip px-2 py-0.5">
                            {plate}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="max-w-xs px-6 py-3.5 text-xs text-slate-600">
                      {res.observaciones || <span className="text-slate-400">—</span>}
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5 text-right">
                      <button
                        type="button"
                        disabled={cancellingId === res.id}
                        onClick={() => handleCancel(res.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 transition hover:bg-red-100 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Cancel
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Add Reservation Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-res-title"
        >
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
              <div>
                <h3 id="add-res-title" className="text-base font-bold text-slate-900">
                  Add Equinsa Reservation
                </h3>
                <p className="text-xs text-slate-500">
                  Create a direct visitor booking in REWE ParkingTA
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="res-titular"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    Titular (Visitor / Host) *
                  </label>
                  <input
                    id="res-titular"
                    type="text"
                    required
                    value={titular}
                    onChange={(e) => setTitular(e.target.value)}
                    placeholder="e.g. Carlos Mendoza"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
                <div>
                  <label
                    htmlFor="res-vehicle-type"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    Vehicle Type
                  </label>
                  <select
                    id="res-vehicle-type"
                    value={vehicleType}
                    onChange={(e) => setVehicleType(e.target.value as VehicleTypeOption)}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  >
                    <option value="standard">Standard</option>
                    <option value="electric">Electric (EV)</option>
                    <option value="disabled">Accessible (PMR)</option>
                  </select>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="res-start"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    Fecha Inicio *
                  </label>
                  <input
                    id="res-start"
                    type="datetime-local"
                    required
                    value={fechaInicio}
                    onChange={(e) => setFechaInicio(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
                <div>
                  <label
                    htmlFor="res-end"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    Fecha Fin *
                  </label>
                  <input
                    id="res-end"
                    type="datetime-local"
                    required
                    value={fechaFin}
                    onChange={(e) => setFechaFin(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="res-plate-1"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    Matrícula 1 *
                  </label>
                  <input
                    id="res-plate-1"
                    type="text"
                    required
                    value={plate1}
                    onChange={(e) => setPlate1(normalizePlate(e.target.value))}
                    placeholder="1234ABC"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm uppercase focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
                <div>
                  <label
                    htmlFor="res-plate-2"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    Matrícula 2 <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  <input
                    id="res-plate-2"
                    type="text"
                    value={plate2}
                    onChange={(e) => setPlate2(normalizePlate(e.target.value))}
                    placeholder="5678XYZ"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm uppercase focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="res-spot"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    Plaza Asignada <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  <input
                    id="res-spot"
                    type="text"
                    value={plazaAsignada}
                    onChange={(e) => setPlazaAsignada(e.target.value)}
                    placeholder="Auto-assign"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
                <div>
                  <label
                    htmlFor="res-obs"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    Observaciones <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  <input
                    id="res-obs"
                    type="text"
                    value={observaciones}
                    onChange={(e) => setObservaciones(e.target.value)}
                    placeholder="Client meeting"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
              </div>

              {formError && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {formError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-full bg-rewe-navy px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-rewe-navyLight disabled:opacity-60"
                >
                  {submitting ? 'Creating…' : 'Create Reservation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
