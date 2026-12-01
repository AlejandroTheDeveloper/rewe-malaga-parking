import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CalendarCheck,
  Car,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  LogOut,
  Send,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import type { EmployeePass, ParkingStatus } from '../types/parking';
import { formatDateTime } from '../utils/format';

interface OverviewTabProps {
  status: ParkingStatus | null;
  passes: EmployeePass[];
  busyPassId: string | null;
  onTogglePassPresence: (passId: string) => Promise<void>;
  onUpdateTotalSpots: (totalSpots: number) => Promise<void>;
  onQuickSendLink: () => void;
}

export function OverviewTab({
  status,
  passes,
  busyPassId,
  onTogglePassPresence,
  onUpdateTotalSpots,
  onQuickSendLink,
}: OverviewTabProps) {
  const [simulatorOpen, setSimulatorOpen] = useState(false);
  const [spotsDraft, setSpotsDraft] = useState<number>(status?.totalSpots ?? 20);
  const [savingSpots, setSavingSpots] = useState(false);

  useEffect(() => {
    if (status?.totalSpots !== undefined) {
      setSpotsDraft(status.totalSpots);
    }
  }, [status?.totalSpots]);

  const totalSpots = status?.totalSpots ?? 0;
  const occupiedByEmployees = status?.occupiedByEmployees ?? 0;
  const reservedForVisitorsToday = status?.reservedForVisitorsToday ?? 0;
  const availableSpots = status?.availableSpots ?? 0;
  const occupancyPercent = status?.occupancyPercent ?? 0;

  const presentPasses = passes.filter((p) => p.estadoPresencia === 'Presente');
  const employeePct = totalSpots > 0 ? Math.min(100, (occupiedByEmployees / totalSpots) * 100) : 0;
  const visitorPct =
    totalSpots > 0 ? Math.min(100 - employeePct, (reservedForVisitorsToday / totalSpots) * 100) : 0;

  const isFull = availableSpots <= 0 && totalSpots > 0;
  const isTight = !isFull && availableSpots <= 3 && totalSpots > 0;

  const handleApplySpots = async (nextSpots: number) => {
    const clamped = Math.max(1, Math.min(200, Math.round(nextSpots)));
    setSpotsDraft(clamped);
    setSavingSpots(true);
    try {
      await onUpdateTotalSpots(clamped);
    } finally {
      setSavingSpots(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Live Availability Hero */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col justify-between gap-6 p-6 lg:flex-row lg:items-center">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  isFull
                    ? 'bg-red-100 text-red-700'
                    : isTight
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-emerald-100 text-emerald-700'
                }`}
              >
                {isFull ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <CircleCheck className="h-3.5 w-3.5" />
                )}
                {isFull ? 'Lot Full' : isTight ? 'Limited Availability' : 'Spots Available'}
              </span>
              <span className="text-xs font-medium text-slate-500">
                Pass Type: I+D6 - PTA I+D6
              </span>
            </div>

            <div className="flex items-baseline gap-2.5">
              <span
                className={`tabular-nums text-4xl font-extrabold tracking-tight sm:text-5xl ${
                  isFull ? 'text-rewe-red' : 'text-slate-900'
                }`}
              >
                {availableSpots} / {totalSpots}
              </span>
              <span className="text-base font-medium text-slate-600 sm:text-lg">
                spots free right now
              </span>
            </div>

            <p className="text-sm text-slate-500">
              Live calculation: {totalSpots} total REWE spots minus {occupiedByEmployees} employee{' '}
              {occupiedByEmployees === 1 ? 'vehicle' : 'vehicles'} inside and{' '}
              {reservedForVisitorsToday} active visitor{' '}
              {reservedForVisitorsToday === 1 ? 'reservation' : 'reservations'} today.
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onQuickSendLink}
              className="inline-flex items-center gap-2 rounded-xl bg-rewe-red px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-rewe-dark active:scale-[0.99]"
            >
              <Send className="h-4 w-4" />
              Send Visitor Link
            </button>
          </div>
        </div>

        {/* Capacity Bar */}
        <div className="border-t border-slate-100 bg-slate-50/70 px-6 py-4">
          <div className="mb-2 flex items-center justify-between text-xs font-medium text-slate-600">
            <span>Occupancy ({occupancyPercent}%)</span>
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-600" />
                Employees ({occupiedByEmployees})
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-rewe-red" />
                Visitors ({reservedForVisitorsToday})
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-slate-200" />
                Free ({availableSpots})
              </span>
            </div>
          </div>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full bg-emerald-600 transition-all duration-300"
              style={{ width: `${employeePct}%` }}
            />
            <div
              className="h-full bg-rewe-red transition-all duration-300"
              style={{ width: `${visitorPct}%` }}
            />
          </div>
        </div>
      </section>

      {/* 3 Breakdown Cards */}
      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Employees Inside
            </span>
            <span className="rounded-lg bg-emerald-50 p-2 text-emerald-700">
              <Car className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-3 tabular-nums text-3xl font-bold text-slate-900">
            {occupiedByEmployees}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Badge status <span className="font-semibold text-emerald-700">Presente</span> · out of{' '}
            {passes.length} passes
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Today&apos;s Visitor Reservas
            </span>
            <span className="rounded-lg bg-rewe-light p-2 text-rewe-red">
              <CalendarCheck className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-3 tabular-nums text-3xl font-bold text-slate-900">
            {reservedForVisitorsToday}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Active reservations holding spots today
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Remaining Free Spots
            </span>
            <span
              className={`rounded-lg p-2 ${
                isFull ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-slate-700'
              }`}
            >
              <Users className="h-4 w-4" />
            </span>
          </div>
          <p
            className={`mt-3 tabular-nums text-3xl font-bold ${
              isFull ? 'text-rewe-red' : 'text-slate-900'
            }`}
          >
            {availableSpots}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {isFull
              ? 'No visitor capacity left right now'
              : 'Available for immediate visitor booking'}
          </p>
        </div>
      </section>

      {/* Currently Parked Employees */}
      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Currently Parked Employees ({presentPasses.length})
            </h2>
            <p className="text-xs text-slate-500">
              Employees with Equinsa barrier presence <span className="font-medium">Presente</span>
            </p>
          </div>
        </div>

        {presentPasses.length === 0 ? (
          <div className="px-6 py-8 text-center text-sm text-slate-500">
            No employee vehicles are currently marked <span className="font-medium">Presente</span>{' '}
            inside the garage.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {presentPasses.map((pass) => (
              <li
                key={pass.id}
                className="flex flex-wrap items-center justify-between gap-3 px-6 py-3.5"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-900">{pass.nombre}</span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      Presente
                    </span>
                    {pass.numeroPlaza && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600">
                        Spot {pass.numeroPlaza}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <div className="flex flex-wrap gap-1.5">
                      {pass.matriculas.map((plate) => (
                        <span key={plate} className="plate-chip px-2 py-0.5">
                          {plate}
                        </span>
                      ))}
                    </div>
                    <span>· Last entry: {formatDateTime(pass.ultimoMovimiento)}</span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busyPassId === pass.id}
                  onClick={() => onTogglePassPresence(pass.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Mark Exited
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Collapsible Mock Simulator */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <button
          type="button"
          onClick={() => setSimulatorOpen((prev) => !prev)}
          className="flex w-full items-center justify-between px-6 py-4 text-left transition hover:bg-slate-50"
        >
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-amber-50 p-2 text-amber-700">
              <SlidersHorizontal className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Mock Portal Simulator
              </h2>
              <p className="text-xs text-slate-500">
                Adjust total REWE spots or toggle employee entry/exit to test full vs. free states
              </p>
            </div>
          </div>
          {simulatorOpen ? (
            <ChevronUp className="h-4 w-4 text-slate-500" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-500" />
          )}
        </button>

        {simulatorOpen && (
          <div className="space-y-6 border-t border-slate-100 bg-slate-50/50 px-6 py-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
              <div className="space-y-2">
                <label
                  htmlFor="sim-total-spots"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
                >
                  Total REWE Allocated Spots
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="sim-total-spots"
                    type="number"
                    min={1}
                    max={200}
                    value={spotsDraft}
                    onChange={(e) => setSpotsDraft(Number(e.target.value))}
                    className="w-24 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-sm font-semibold text-slate-900 focus:border-rewe-red focus:outline-none focus:ring-2 focus:ring-rewe-red/20"
                  />
                  <button
                    type="button"
                    disabled={savingSpots}
                    onClick={() => handleApplySpots(spotsDraft)}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
                  >
                    {savingSpots ? 'Saving…' : 'Apply'}
                  </button>
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-slate-400">Presets:</span>
                    {[2, 5, 10, 20].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={savingSpots}
                        onClick={() => handleApplySpots(preset)}
                        className={`rounded-md border px-2 py-1 text-xs font-medium transition ${
                          totalSpots === preset
                            ? 'border-rewe-red bg-rewe-light text-rewe-red'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {preset} spots
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                Quick Employee Barrier Presence Toggle
              </p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {passes.slice(0, 9).map((pass) => {
                  const isPresent = pass.estadoPresencia === 'Presente';
                  return (
                    <button
                      key={pass.id}
                      type="button"
                      disabled={busyPassId === pass.id}
                      onClick={() => onTogglePassPresence(pass.id)}
                      className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
                        isPresent
                          ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 hover:bg-emerald-100/70'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      } disabled:opacity-50`}
                    >
                      <span className="truncate pr-2 font-medium">{pass.nombre}</span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          isPresent
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {pass.estadoPresencia}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
