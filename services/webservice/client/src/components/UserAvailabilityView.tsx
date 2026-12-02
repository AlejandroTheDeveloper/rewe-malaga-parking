import {
  AlertTriangle,
  CalendarCheck,
  Car,
  CircleCheck,
  Lock,
  RefreshCw,
  Users,
} from 'lucide-react';
import type { ParkingStatus } from '../types/parking';

interface UserAvailabilityViewProps {
  status: ParkingStatus | null;
  syncing: boolean;
  onSync: () => void;
}

export function UserAvailabilityView({
  status,
  syncing,
  onSync,
}: UserAvailabilityViewProps) {
  const totalSpots = status?.totalSpots ?? 0;
  const occupiedByEmployees = status?.occupiedByEmployees ?? 0;
  const reservedForVisitorsToday = status?.reservedForVisitorsToday ?? 0;
  const availableSpots = status?.availableSpots ?? 0;
  const occupancyPercent = status?.occupancyPercent ?? 0;

  const isFull = status?.isFull ?? (availableSpots <= 0 && totalSpots > 0);
  const isTight = !isFull && availableSpots <= 3 && totalSpots > 0;

  const employeePct = totalSpots > 0 ? Math.min(100, (occupiedByEmployees / totalSpots) * 100) : 0;
  const visitorPct =
    totalSpots > 0 ? Math.min(100 - employeePct, (reservedForVisitorsToday / totalSpots) * 100) : 0;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {/* Prominent Garage Full Banner when 0 spots free */}
      {isFull && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-300 bg-rose-600 px-5 py-4 text-white shadow-md"
        >
          <div className="flex items-center gap-3">
            <AlertTriangle className="h-6 w-6 shrink-0" />
            <div>
              <h2 className="text-base font-bold">Garage Full — 0 spots available</h2>
              <p className="text-xs text-rose-100">
                All {totalSpots} REWE spaces at Málaga TechPark PTA are currently occupied or
                reserved.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onSync}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-white/25 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      )}

      {/* Main Availability Card (REWE digital Navy & Lime) */}
      <section className="overflow-hidden rounded-3xl bg-gradient-to-br from-rewe-navy via-rewe-navy to-rewe-midnight text-white shadow-lg">
        <div className="flex flex-col justify-between gap-4 p-6 sm:flex-row sm:items-center">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 text-xs font-bold ${
                  isFull
                    ? 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/40'
                    : isTight
                      ? 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-300/40'
                      : 'bg-rewe-lime/20 text-rewe-lime ring-1 ring-rewe-lime/40'
                }`}
              >
                {isFull ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <CircleCheck className="h-3.5 w-3.5" />
                )}
                {isFull ? 'Garage Full' : isTight ? 'Limited Availability' : 'Spots Available'}
              </span>
              <span className="text-xs font-medium text-rewe-muted">
                Parking Availability · Málaga TechPark PTA
              </span>
            </div>

            <div className="flex items-baseline gap-2.5">
              <span
                className={`tabular-nums text-4xl font-extrabold tracking-tight sm:text-5xl ${
                  isFull ? 'text-rose-300' : 'text-rewe-lime'
                }`}
              >
                {availableSpots} / {totalSpots}
              </span>
              <span className="text-base font-medium text-white/85 sm:text-lg">
                spots free right now
              </span>
            </div>

            <p className="text-sm text-rewe-muted">
              Live occupancy across REWE&apos;s {totalSpots} allocated spaces.
            </p>
          </div>

          <button
            type="button"
            onClick={onSync}
            disabled={syncing}
            className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-full bg-rewe-lime px-4 py-2.5 text-xs font-bold text-rewe-navy shadow-sm transition hover:bg-rewe-limeHover disabled:opacity-60 sm:self-center"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Syncing…' : 'Sync Now'}</span>
          </button>
        </div>

        <div className="border-t border-white/10 bg-rewe-midnight/60 px-6 py-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-rewe-muted">
            <span className="text-white/90">Occupancy ({occupancyPercent}%)</span>
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5 text-white/85">
                <span className="h-2.5 w-2.5 rounded-sm bg-rewe-lime" />
                Employees ({occupiedByEmployees})
              </span>
              <span className="inline-flex items-center gap-1.5 text-white/85">
                <span className="h-2.5 w-2.5 rounded-sm bg-sky-400" />
                Visitors ({reservedForVisitorsToday})
              </span>
              <span className="inline-flex items-center gap-1.5 text-white/85">
                <span className="h-2.5 w-2.5 rounded-sm bg-white/20" />
                Free ({availableSpots})
              </span>
            </div>
          </div>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-white/15">
            <div
              className="h-full bg-rewe-lime transition-all duration-300"
              style={{ width: `${employeePct}%` }}
            />
            <div
              className="h-full bg-sky-400 transition-all duration-300"
              style={{ width: `${visitorPct}%` }}
            />
          </div>
        </div>
      </section>

      {/* Aggregate Counts */}
      <section className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Employees Inside
            </span>
            <span className="rounded-xl bg-rewe-ice p-2 text-rewe-navy">
              <Car className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-3 tabular-nums text-3xl font-extrabold text-rewe-midnight">
            {occupiedByEmployees}
          </p>
          <p className="mt-1 text-xs text-slate-500">Active employee vehicles inside</p>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Visitor Reservations Today
            </span>
            <span className="rounded-xl bg-rewe-navy p-2 text-rewe-lime">
              <CalendarCheck className="h-4 w-4" />
            </span>
          </div>
          <p className="mt-3 tabular-nums text-3xl font-extrabold text-rewe-midnight">
            {reservedForVisitorsToday}
          </p>
          <p className="mt-1 text-xs text-slate-500">Spots held for visitors today</p>
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Remaining Free Spots
            </span>
            <span
              className={`rounded-xl p-2 ${
                isFull ? 'bg-rose-50 text-rose-700' : 'bg-rewe-ice text-rewe-navy'
              }`}
            >
              <Users className="h-4 w-4" />
            </span>
          </div>
          <p
            className={`mt-3 tabular-nums text-3xl font-extrabold ${
              isFull ? 'text-rose-600' : 'text-rewe-navy'
            }`}
          >
            {availableSpots}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {isFull ? 'Garage at full capacity' : 'Available right now'}
          </p>
        </div>
      </section>

      {/* Privacy Notice */}
      <div className="flex items-center gap-2.5 rounded-2xl border border-rewe-iceBorder bg-rewe-ice/60 px-4 py-3 text-xs font-medium text-rewe-navy shadow-sm">
        <Lock className="h-4 w-4 shrink-0 text-rewe-navy" />
        <span>
          Normal user view — employee names, license plates, and portal admin controls are restricted
          to admins.
        </span>
      </div>
    </div>
  );
}
