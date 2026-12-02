import {
  Accessibility,
  AlertTriangle,
  Bell,
  Car,
  CircleCheck,
  Lock,
  RefreshCw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type { ParkingStatus } from '../types/parking';

interface ExtendedSlotCounts {
  total?: number;
  available?: number;
  occupied?: number;
  reserved?: number;
  evAvailable?: number;
  evTotal?: number;
  disabledAvailable?: number;
  disabledTotal?: number;
}

type CommuterStatus = ParkingStatus & {
  evAvailable?: number;
  evTotal?: number;
  disabledAvailable?: number;
  disabledTotal?: number;
  slotCounts?: ExtendedSlotCounts;
  siteName?: string;
};

interface CommuterPageProps {
  status: ParkingStatus | null;
  syncing: boolean;
  onSync: () => void;
  onOpenAlerts?: () => void;
}

function getOptionalCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

export function CommuterPage({
  status,
  syncing,
  onSync,
  onOpenAlerts,
}: CommuterPageProps) {
  const extended = status as CommuterStatus | null;

  const totalSpots = extended?.totalSpots ?? 0;
  const occupiedByEmployees = extended?.occupiedByEmployees ?? 0;
  const reservedForVisitorsToday = extended?.reservedForVisitorsToday ?? 0;
  const availableSpots = extended?.availableSpots ?? 0;
  const occupancyPercent = extended?.occupancyPercent ?? 0;

  const isFull = extended?.isFull ?? (availableSpots <= 0 && totalSpots > 0);
  const isLimited = !isFull && availableSpots <= 3 && totalSpots > 0;

  const commuteBadge = isFull
    ? {
        label: 'Lot Full',
        hint: 'Consider public transit or remote work before commuting.',
        className: 'bg-rose-500/20 text-rose-200 ring-1 ring-rose-400/40',
      }
    : isLimited
      ? {
          label: 'Limited Spots',
          hint: 'Only a few bays remain — check again before departure.',
          className: 'bg-amber-400/20 text-amber-200 ring-1 ring-amber-300/40',
        }
      : {
          label: 'Safe to Commute',
          hint: 'Healthy availability across the Málaga TechPark PTA lot.',
          className: 'bg-rewe-lime/20 text-rewe-lime ring-1 ring-rewe-lime/40',
        };

  const evTotal =
    getOptionalCount(extended?.evTotal) ??
    getOptionalCount(extended?.slotCounts?.evTotal) ??
    2;
  const rawEvAvailable =
    getOptionalCount(extended?.evAvailable) ??
    getOptionalCount(extended?.slotCounts?.evAvailable);
  const evAvailable =
    rawEvAvailable !== undefined ? rawEvAvailable : isFull ? 0 : undefined;

  const disabledTotal =
    getOptionalCount(extended?.disabledTotal) ??
    getOptionalCount(extended?.slotCounts?.disabledTotal) ??
    1;
  const rawDisabledAvailable =
    getOptionalCount(extended?.disabledAvailable) ??
    getOptionalCount(extended?.slotCounts?.disabledAvailable);
  const disabledAvailable =
    rawDisabledAvailable !== undefined
      ? rawDisabledAvailable
      : isFull
        ? 0
        : undefined;

  const employeePct =
    totalSpots > 0 ? Math.min(100, (occupiedByEmployees / totalSpots) * 100) : 0;
  const visitorPct =
    totalSpots > 0
      ? Math.min(100 - employeePct, (reservedForVisitorsToday / totalSpots) * 100)
      : 0;

  const lastSyncedLabel = extended?.lastSyncedAt
    ? new Date(extended.lastSyncedAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

  return (
    <div className="mx-auto w-full max-w-2xl space-y-5 px-1 sm:px-0">
      {/* Lot Full Alert Banner */}
      {isFull && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-2xl border border-rose-300 bg-rose-600 px-4 py-4 text-white shadow-md sm:flex-row sm:items-center sm:justify-between sm:px-5"
        >
          <div className="flex items-start gap-3 sm:items-center">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 sm:mt-0 sm:h-6 sm:w-6" />
            <div>
              <h2 className="text-sm font-bold sm:text-base">
                Lot Full — 0 bays free right now
              </h2>
              <p className="text-xs text-rose-100">
                All {totalSpots} REWE spaces at {extended?.siteName || 'Málaga TechPark PTA'} are
                currently occupied or reserved.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onSync}
            disabled={syncing}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-white/15 px-4 py-2 text-xs font-bold text-white transition hover:bg-white/25 disabled:opacity-60 sm:w-auto"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      )}

      {/* REWE Navy / Lime Availability Hero */}
      <section className="overflow-hidden rounded-3xl bg-gradient-to-br from-rewe-navy via-rewe-navy to-rewe-midnight text-white shadow-xl">
        <div className="space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${commuteBadge.className}`}
            >
              {isFull ? (
                <AlertTriangle className="h-3.5 w-3.5" />
              ) : (
                <CircleCheck className="h-3.5 w-3.5" />
              )}
              <span>{commuteBadge.label}</span>
            </span>

            <span className="text-[11px] font-medium text-rewe-muted">
              Updated {lastSyncedLabel}
            </span>
          </div>

          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-rewe-muted">
                {extended?.siteName || 'Málaga TechPark PTA · Employee Commuter View'}
              </p>
              <div className="flex items-baseline gap-2.5">
                <span
                  className={`tabular-nums text-4xl font-extrabold tracking-tight sm:text-5xl ${
                    isFull ? 'text-rose-300' : 'text-rewe-lime'
                  }`}
                >
                  {availableSpots}
                </span>
                <span className="text-lg font-semibold text-white/75">
                  / {totalSpots} free spots
                </span>
              </div>
              <p className="text-xs text-white/80 sm:text-sm">{commuteBadge.hint}</p>
            </div>

            <button
              type="button"
              onClick={onSync}
              disabled={syncing}
              className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-rewe-lime px-5 py-3 text-xs font-extrabold text-rewe-navy shadow-sm transition hover:bg-rewe-limeHover active:scale-[0.99] disabled:opacity-60 sm:w-auto sm:py-2.5"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Checking Lot…' : 'Refresh Live Count'}</span>
            </button>
          </div>
        </div>

        {/* Occupancy Bar */}
        <div className="border-t border-white/10 bg-rewe-midnight/70 px-5 py-4 sm:px-6">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
            <span className="font-semibold text-white">
              Lot Occupancy · <span className="tabular-nums">{occupancyPercent}%</span>
            </span>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-white/85">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-rewe-lime" />
                Employees ({occupiedByEmployees})
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-sky-400" />
                Visitors ({reservedForVisitorsToday})
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-white/25" />
                Free ({availableSpots})
              </span>
            </div>
          </div>

          <div
            className="flex h-3.5 w-full overflow-hidden rounded-full bg-white/15"
            aria-label={`Parking occupancy ${occupancyPercent}%`}
          >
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

      {/* EV & Accessible Slot Summary Cards */}
      <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="inline-flex items-center gap-1 rounded-full bg-rewe-ice px-2.5 py-0.5 text-[11px] font-bold text-rewe-navy">
                PTA-01 · PTA-02
              </span>
              <h3 className="mt-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                EV Charging Bays
              </h3>
            </div>
            <span className="rounded-xl bg-rewe-navy p-2.5 text-rewe-lime">
              <Zap className="h-4 w-4" />
            </span>
          </div>

          <div className="mt-3 flex items-baseline gap-1.5">
            <span className="tabular-nums text-3xl font-extrabold text-rewe-midnight">
              {evAvailable !== undefined ? evAvailable : '—'}
            </span>
            <span className="text-sm font-semibold text-slate-500">
              / {evTotal} {evTotal === 1 ? 'bay free' : 'bays free'}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {evAvailable === 0
              ? 'All EV charging spaces currently in use.'
              : evAvailable !== undefined
                ? 'Electric vehicle chargers ready for employees.'
                : 'Live bay breakdown updates on next reader sync.'}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="inline-flex items-center gap-1 rounded-full bg-rewe-ice px-2.5 py-0.5 text-[11px] font-bold text-rewe-navy">
                PTA-03
              </span>
              <h3 className="mt-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                Accessible Priority Bay
              </h3>
            </div>
            <span className="rounded-xl bg-rewe-ice p-2.5 text-rewe-navy">
              <Accessibility className="h-4 w-4" />
            </span>
          </div>

          <div className="mt-3 flex items-baseline gap-1.5">
            <span className="tabular-nums text-3xl font-extrabold text-rewe-midnight">
              {disabledAvailable !== undefined ? disabledAvailable : '—'}
            </span>
            <span className="text-sm font-semibold text-slate-500">
              / {disabledTotal} {disabledTotal === 1 ? 'bay free' : 'bays free'}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {disabledAvailable === 0
              ? 'Accessible bay PTA-03 is currently occupied.'
              : disabledAvailable !== undefined
                ? 'Step-free access adjacent to main lobby lift.'
                : 'Live bay breakdown updates on next reader sync.'}
          </p>
        </div>
      </section>

      {/* Compact Aggregate Strip */}
      <section className="grid grid-cols-3 gap-2.5 rounded-2xl border border-slate-200/80 bg-white p-3.5 text-center shadow-sm sm:gap-4 sm:p-4">
        <div>
          <p className="flex items-center justify-center gap-1 text-[11px] font-semibold text-slate-500">
            <Car className="h-3.5 w-3.5 text-rewe-navy" />
            <span>Employees</span>
          </p>
          <p className="mt-1 tabular-nums text-lg font-extrabold text-rewe-midnight sm:text-xl">
            {occupiedByEmployees}
          </p>
        </div>
        <div className="border-x border-slate-200/80">
          <p className="text-[11px] font-semibold text-slate-500">Visitors</p>
          <p className="mt-1 tabular-nums text-lg font-extrabold text-rewe-midnight sm:text-xl">
            {reservedForVisitorsToday}
          </p>
        </div>
        <div>
          <p className="text-[11px] font-semibold text-slate-500">Free</p>
          <p
            className={`mt-1 tabular-nums text-lg font-extrabold sm:text-xl ${
              isFull ? 'text-rose-600' : 'text-rewe-navy'
            }`}
          >
            {availableSpots}
          </p>
        </div>
      </section>

      {/* 1-Click Configure Personal Lot Alerts CTA (only when alert handler is wired) */}
      {onOpenAlerts && (
        <section className="rounded-2xl border border-rewe-navy/15 bg-white p-4 shadow-sm sm:flex sm:items-center sm:justify-between sm:gap-4 sm:p-5">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 rounded-xl bg-rewe-navy p-2.5 text-rewe-lime">
              <Bell className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-rewe-midnight">
                Personal Lot Alerts
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Get notified on Teams or email when the garage fills up or bays reopen.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenAlerts}
            className="mt-3.5 flex w-full shrink-0 items-center justify-center gap-2 rounded-full bg-rewe-navy px-5 py-3 text-xs font-bold text-rewe-lime shadow-sm transition hover:bg-rewe-navyLight active:scale-[0.99] sm:mt-0 sm:w-auto sm:py-2.5"
          >
            <Bell className="h-3.5 w-3.5" />
            <span>Configure Personal Lot Alerts</span>
          </button>
        </section>
      )}

      {/* GDPR Privacy-by-Design Notice */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-rewe-iceBorder bg-rewe-ice/60 px-4 py-3 text-xs font-medium text-rewe-navy shadow-sm sm:items-center">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-rewe-navy sm:mt-0" />
        <span className="flex-1">
          Privacy-by-Design commuter view — aggregate availability only. Employee names,
          license plates, and admin controls are strictly omitted.
        </span>
        <ShieldCheck className="hidden h-4 w-4 shrink-0 text-rewe-navy/70 sm:block" />
      </div>
    </div>
  );
}
