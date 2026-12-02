import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import {
  Accessibility,
  AlertCircle,
  CalendarRange,
  Car,
  CheckCircle2,
  MapPin,
  Plus,
  RefreshCw,
  ShieldCheck,
  Train,
  Trash2,
  UserCheck,
  Zap,
} from 'lucide-react';
import { ApiError, parkingApi } from '../api/client';
import { ReweDigitalLogo } from '../components/ReweDigitalLogo';
import type { PublicInviteLookup, Reservation, VisitorInvite } from '../types/parking';
import { formatDateTime, formatShortDate, normalizePlate } from '../utils/format';

type VehicleType = 'standard' | 'ev' | 'pmr';

type ConflictCode =
  | 'PARKING_FULL'
  | 'RESERVATION_OVERLAP'
  | 'SLOT_TYPE_UNAVAILABLE'
  | 'CONFLICT';

interface ConflictState {
  code: ConflictCode;
  title: string;
  reason: string;
  alternativeAction: string;
}

const VEHICLE_TYPE_OPTIONS: {
  id: VehicleType;
  label: string;
  hint: string;
  icon: typeof Car;
}[] = [
  { id: 'standard', label: 'Standard', hint: 'Regular bay', icon: Car },
  { id: 'ev', label: 'Electric (EV)', hint: '4h charging bay', icon: Zap },
  { id: 'pmr', label: 'Accessible (PMR)', hint: 'Mobility bay', icon: Accessibility },
];

function formatVehicleTypeBadge(raw?: string): {
  label: string;
  className: string;
  icon: typeof Car;
} | null {
  switch (raw) {
    case 'ev':
    case 'electric':
      return {
        label: 'Electric (EV)',
        className: 'border-emerald-200 bg-emerald-50 text-emerald-800',
        icon: Zap,
      };
    case 'pmr':
    case 'disabled':
      return {
        label: 'Accessible (PMR)',
        className: 'border-sky-200 bg-sky-50 text-sky-800',
        icon: Accessibility,
      };
    case 'standard':
      return {
        label: 'Standard',
        className: 'border-slate-200 bg-slate-100 text-slate-700',
        icon: Car,
      };
    default:
      return null;
  }
}

function parseConflictError(err: unknown, hostName?: string): ConflictState | null {
  if (!(err instanceof ApiError)) return null;

  const detailsObj =
    err.payload?.details && typeof err.payload.details === 'object'
      ? (err.payload.details as Record<string, unknown>)
      : undefined;
  const rawCode =
    (typeof err.payload?.code === 'string' && err.payload.code) ||
    (typeof detailsObj?.code === 'string' && detailsObj.code) ||
    undefined;

  const isConflict =
    err.status === 409 ||
    rawCode === 'PARKING_FULL' ||
    rawCode === 'RESERVATION_OVERLAP' ||
    rawCode === 'SLOT_TYPE_UNAVAILABLE';

  if (!isConflict) return null;

  const host = hostName || 'your REWE host';

  if (rawCode === 'RESERVATION_OVERLAP') {
    return {
      code: 'RESERVATION_OVERLAP',
      title: 'Parking Full — Reservation Overlap',
      reason:
        err.message ||
        'This vehicle license plate or visit window overlaps an existing parking reservation.',
      alternativeAction: `Please verify your license plate or contact ${host} for alternative parking or reception validation. Public transit: Málaga TechPark Metro / EMT Bus Line 25.`,
    };
  }

  if (rawCode === 'SLOT_TYPE_UNAVAILABLE') {
    return {
      code: 'SLOT_TYPE_UNAVAILABLE',
      title: 'Parking Full — Bay Type Unavailable',
      reason:
        err.message ||
        'No parking bays of your selected vehicle type are currently available for this window.',
      alternativeAction: `Check availability again, switch to a Standard bay if suitable, or contact ${host} for visitor reception guidance.`,
    };
  }

  return {
    code: rawCode === 'PARKING_FULL' ? 'PARKING_FULL' : 'CONFLICT',
    title: 'Parking Full — No Spots Available',
    reason:
      err.message ||
      'All REWE spaces at Málaga TechPark PTA are currently occupied or reserved for this window.',
    alternativeAction: `Contact ${host} for visitor reception arrangements, or travel via Málaga TechPark Metro / EMT Bus Line 25.`,
  };
}

interface ConfirmationPassProps {
  invite?: VisitorInvite;
  reservation?: Reservation;
  alreadyRedeemed?: boolean;
}

function ConfirmationPass({ invite, reservation, alreadyRedeemed }: ConfirmationPassProps) {
  const localizador = reservation?.localizador || invite?.localizador || 'CONFIRMED';
  const plaza = reservation?.plazaAsignada || 'REWE Visitor Zone';
  const plates = reservation?.matriculas ?? [];
  const assignedVehicleType =
    (reservation as (Reservation & { vehicleType?: string }) | undefined)?.vehicleType ||
    (invite as (VisitorInvite & { vehicleType?: string }) | undefined)?.vehicleType;
  const vehicleBadge = formatVehicleTypeBadge(assignedVehicleType);
  const startLabel = reservation
    ? formatDateTime(reservation.fechaInicio)
    : invite
      ? formatShortDate(invite.startDate)
      : '—';
  const endLabel = reservation
    ? formatDateTime(reservation.fechaFin)
    : invite
      ? formatShortDate(invite.endDate)
      : '—';

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-600 text-white shadow-sm">
          <CheckCircle2 className="h-6 w-6" />
        </div>
        <h2 className="mt-3 text-lg font-bold text-emerald-950">
          {alreadyRedeemed ? 'Parking Pass Already Registered' : 'Parking Spot Confirmed!'}
        </h2>
        <p className="mt-1 text-xs text-emerald-800">
          {alreadyRedeemed
            ? 'This visitor invitation was already redeemed. Here is your active Equinsa parking pass.'
            : 'Your vehicle license plate has been registered in the Equinsa Parking system.'}
        </p>
      </div>

      {/* Pass Ticket */}
      <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-md">
        <div className="flex items-center justify-between bg-rewe-navy px-5 py-4 text-white">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-rewe-muted">
              Equinsa Localizador
            </p>
            <p className="mt-0.5 font-mono text-2xl font-extrabold tracking-wider text-rewe-lime">
              {localizador}
            </p>
          </div>
          <div className="text-right">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-rewe-muted">
              Plaza Asignada
            </p>
            <p className="mt-0.5 font-mono text-lg font-bold text-rewe-ice">{plaza}</p>
          </div>
        </div>

        <div className="space-y-4 p-5 text-sm">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <span className="text-xs font-medium text-slate-500">Visitor / Titular</span>
              <p className="font-semibold text-slate-900">
                {reservation?.titular || invite?.visitorName || 'REWE Visitor'}
              </p>
            </div>
            <div>
              <span className="text-xs font-medium text-slate-500">Host</span>
              <p className="font-semibold text-slate-900">{invite?.hostName || 'REWE Host'}</p>
            </div>
          </div>

          <div className="rounded-xl border border-slate-100 bg-slate-50 p-3.5 text-xs">
            <div className="font-semibold text-slate-700">Valid Access Window</div>
            <div className="mt-1 text-slate-600">
              <span className="font-medium text-slate-900">{startLabel}</span> →{' '}
              <span className="font-medium text-slate-900">{endLabel}</span>
            </div>
            {invite && (
              <div className="mt-0.5 text-slate-500">
                Duration: {invite.durationDays} {invite.durationDays === 1 ? 'day' : 'days'}
              </div>
            )}
          </div>

          {plates.length > 0 && (
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <span className="text-xs font-medium text-slate-500">Registered License Plate(s)</span>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {plates.map((plate) => (
                    <span key={plate} className="plate-chip px-3 py-1 text-sm">
                      {plate}
                    </span>
                  ))}
                </div>
              </div>

              {vehicleBadge && (
                <div className="text-right">
                  <span className="block text-xs font-medium text-slate-500">Assigned Bay Type</span>
                  <span
                    className={`mt-1.5 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${vehicleBadge.className}`}
                  >
                    <vehicleBadge.icon className="h-3.5 w-3.5" />
                    {vehicleBadge.label}
                  </span>
                </div>
              )}
            </div>
          )}

          {plates.length === 0 && vehicleBadge && (
            <div>
              <span className="text-xs font-medium text-slate-500">Assigned Bay Type</span>
              <div className="mt-1.5">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${vehicleBadge.className}`}
                >
                  <vehicleBadge.icon className="h-3.5 w-3.5" />
                  {vehicleBadge.label}
                </span>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-rewe-iceBorder bg-rewe-ice/60 p-4 text-xs text-rewe-midnight">
            <div className="flex items-center gap-1.5 font-semibold text-rewe-navy">
              <MapPin className="h-4 w-4 text-rewe-navy" />
              Arrival Instructions · Málaga TechPark PTA (I+D6)
            </div>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-rewe-navy/90">
              <li>Drive up to the REWE / Building I+D6 Equinsa barrier camera.</li>
              <li>
                License plate recognition (LPR) will automatically open the barrier for your
                registered plate(s).
              </li>
              <li>
                Keep your <span className="font-mono font-bold">{localizador}</span> code handy in
                case security requests verification at reception.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

export function VisitorPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [lookup, setLookup] = useState<PublicInviteLookup | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [visitorName, setVisitorName] = useState('');
  const [plates, setPlates] = useState<string[]>(['']);
  const [vehicleType, setVehicleType] = useState<VehicleType>('standard');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<ConflictState | null>(null);
  const [confirmed, setConfirmed] = useState<{
    reservation: Reservation;
    invite: VisitorInvite;
  } | null>(null);

  const loadInvite = useCallback(
    async (isRecheck = false) => {
      if (isRecheck) {
        setRechecking(true);
      } else {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const data = await parkingApi.getPublicInvite(token);
        setLookup(data);
        if (data.invite?.visitorName) {
          setVisitorName((prev) => prev || data.invite?.visitorName || '');
        }
        if (isRecheck) {
          setConflictState(null);
          setSubmitError(null);
        }
      } catch (err) {
        setLoadError(
          err instanceof Error ? err.message : 'Unable to verify this parking invitation.'
        );
      } finally {
        setLoading(false);
        setRechecking(false);
      }
    },
    [token]
  );

  useEffect(() => {
    void loadInvite(false);
  }, [loadInvite]);

  const handlePlateChange = (index: number, value: string) => {
    const clean = normalizePlate(value);
    setPlates((prev) => prev.map((item, idx) => (idx === index ? clean : item)));
  };

  const handleAddSecondPlate = () => {
    if (plates.length < 2) {
      setPlates((prev) => [...prev, '']);
    }
  };

  const handleRemoveSecondPlate = () => {
    if (plates.length > 1) {
      setPlates((prev) => prev.slice(0, 1));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setConflictState(null);
    const cleanedPlates = plates.map((p) => normalizePlate(p)).filter(Boolean);
    if (!visitorName.trim()) {
      setSubmitError('Please enter your full name.');
      return;
    }
    if (cleanedPlates.length === 0) {
      setSubmitError('Please enter at least one valid vehicle license plate.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        visitorName: visitorName.trim(),
        matriculas: cleanedPlates,
        email: email.trim() || undefined,
        company: company.trim() || undefined,
        vehicleType,
      } as any;
      const result = await parkingApi.redeemPublicInvite(token, payload);
      setConfirmed(result);
    } catch (err) {
      const parsedConflict = parseConflictError(err, lookup?.invite?.hostName);
      if (parsedConflict) {
        setConflictState(parsedConflict);
      } else {
        setSubmitError(
          err instanceof Error ? err.message : 'Unable to complete parking reservation.'
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const invite = lookup?.invite;
  const availability = lookup?.availability;
  const isRedeemed = invite?.status === 'redeemed';
  const isExpiredOrRevoked = invite?.status === 'expired' || invite?.status === 'revoked';
  const isFull = availability ? !availability.canReserve : false;

  return (
    <div className="min-h-screen bg-rewe-surface px-4 py-6 sm:py-10">
      <div className="mx-auto max-w-lg space-y-5">
        {/* Standalone REWE digital Brand Header */}
        <header className="flex items-center justify-between rounded-2xl bg-rewe-navy px-5 py-4 text-white shadow-md">
          <div className="flex items-center gap-3.5">
            <ReweDigitalLogo variant="dark-bg" />
            <div className="h-6 w-px bg-white/15" aria-hidden="true" />
            <div>
              <h1 className="text-base font-bold text-white">
                Parking<span className="text-rewe-lime">TA</span>
              </h1>
              <p className="text-xs text-rewe-muted">Visitor Parking Self-Service</p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1 rounded-full border border-rewe-lime/35 bg-rewe-lime/15 px-2.5 py-1 text-[11px] font-semibold text-rewe-lime">
            <ShieldCheck className="h-3.5 w-3.5" />
            PTA Málaga
          </span>
        </header>

        {/* Body */}
        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 shadow-sm">
            Verifying your parking invitation…
          </div>
        ) : loadError || !lookup || (!lookup.valid && !invite) ? (
          <div className="rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm">
            <AlertCircle className="mx-auto h-10 w-10 text-rose-600" />
            <h2 className="mt-3 text-base font-bold text-rewe-midnight">Invalid Parking Link</h2>
            <p className="mt-1 text-sm text-slate-600">
              {loadError || lookup?.reason || 'This visitor parking link could not be found.'}
            </p>
            <p className="mt-3 text-xs text-slate-400">
              Please contact your REWE host for a fresh invitation link.
            </p>
          </div>
        ) : confirmed ? (
          <ConfirmationPass invite={confirmed.invite} reservation={confirmed.reservation} />
        ) : isRedeemed && invite ? (
          <ConfirmationPass
            invite={invite}
            reservation={lookup.reservation}
            alreadyRedeemed
          />
        ) : !lookup.valid || isExpiredOrRevoked ? (
          <div className="rounded-2xl border border-amber-200 bg-white p-6 text-center shadow-sm">
            <AlertCircle className="mx-auto h-10 w-10 text-amber-600" />
            <h2 className="mt-3 text-base font-bold text-rewe-midnight">
              {invite?.status === 'revoked'
                ? 'Invitation Revoked'
                : invite?.status === 'expired'
                  ? 'Invitation Expired'
                  : 'Invitation Unavailable'}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {lookup.reason ||
                'This visitor parking invitation is no longer active. Please reach out to your REWE host.'}
            </p>
            {invite && (
              <div className="mt-4 rounded-xl bg-slate-50 px-4 py-3 text-xs text-slate-500">
                Host: <span className="font-semibold text-slate-700">{invite.hostName}</span> ·
                Window: {formatShortDate(invite.startDate)} – {formatShortDate(invite.endDate)}
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
            {/* Invitation Details Banner */}
            <div className="border-b border-slate-100 bg-rewe-ice/40 p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                    <UserCheck className="h-3.5 w-3.5 text-rewe-navy" />
                    Invited by {invite?.hostName}
                  </span>
                  <h2 className="mt-1 text-lg font-bold text-rewe-midnight">
                    Register Your Vehicle
                  </h2>
                </div>
                {availability && (
                  <span
                    className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${
                      isFull
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-rewe-navy text-rewe-lime'
                    }`}
                  >
                    {isFull
                      ? 'Lot Full'
                      : `${availability.availableSpotsForWindow} spot${
                          availability.availableSpotsForWindow === 1 ? '' : 's'
                        } free`}
                  </span>
                )}
              </div>

              {invite && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-rewe-iceBorder bg-white px-3.5 py-2.5 text-xs text-slate-700">
                  <CalendarRange className="h-4 w-4 text-rewe-navy" />
                  <span>
                    <strong className="text-rewe-midnight">
                      {formatShortDate(invite.startDate)}
                    </strong>{' '}
                    to{' '}
                    <strong className="text-rewe-midnight">{formatShortDate(invite.endDate)}</strong>
                  </span>
                  <span className="rounded-full bg-rewe-ice px-2 py-0.5 font-semibold text-rewe-navy">
                    {invite.durationDays} {invite.durationDays === 1 ? 'day' : 'days'}
                  </span>
                </div>
              )}

              {invite?.notes && (
                <p className="mt-2 text-xs text-slate-500">Note: {invite.notes}</p>
              )}
            </div>

            {/* Full Lot Notice, 409 Conflict Banner, or Registration Form */}
            {isFull ? (
              <div className="space-y-4 p-6 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 text-rose-600">
                  <AlertCircle className="h-6 w-6" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-rewe-midnight">
                    Parking Full — No Spots Available
                  </h3>
                  <p className="mt-1 text-sm text-slate-600">
                    All {availability?.totalSpots} REWE spaces at Málaga TechPark PTA are currently
                    occupied or reserved for this window.
                  </p>
                </div>
                <div className="rounded-xl border border-rewe-iceBorder bg-rewe-ice/50 p-3.5 text-left text-xs text-rewe-midnight">
                  <div className="flex items-center gap-1.5 font-semibold text-rewe-navy">
                    <Train className="h-4 w-4 shrink-0" />
                    Alternative Options
                  </div>
                  <p className="mt-1 text-slate-700">
                    Please contact <span className="font-semibold">{invite?.hostName}</span> for
                    visitor parking validation, or arrive via Málaga TechPark Metro / EMT Bus Line 25.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={rechecking}
                  onClick={() => void loadInvite(true)}
                  className="inline-flex items-center justify-center gap-2 rounded-full border border-slate-300 bg-white px-5 py-2.5 text-xs font-bold text-rewe-navy shadow-sm transition hover:bg-rewe-ice/60 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${rechecking ? 'animate-spin' : ''}`} />
                  {rechecking ? 'Checking Availability…' : 'Check Availability Again'}
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4 p-5">
                {conflictState && (
                  <div
                    role="alert"
                    className="space-y-3 rounded-2xl border border-rose-300 bg-rose-50 p-4 text-left"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-sm font-bold text-rose-950">{conflictState.title}</h3>
                          <span className="rounded-full bg-rose-200/80 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-900">
                            {conflictState.code}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-rose-800">{conflictState.reason}</p>
                      </div>
                    </div>

                    <div className="rounded-xl border border-rose-200 bg-white/90 px-3 py-2.5 text-xs text-slate-700">
                      <div className="flex items-center gap-1.5 font-semibold text-rewe-navy">
                        <Train className="h-3.5 w-3.5 shrink-0" />
                        Recommended Next Step
                      </div>
                      <p className="mt-1">{conflictState.alternativeAction}</p>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={rechecking}
                        onClick={() => void loadInvite(true)}
                        className="inline-flex items-center gap-1.5 rounded-full bg-rewe-navy px-4 py-2 text-xs font-bold text-rewe-lime shadow-sm transition hover:bg-rewe-navyLight disabled:opacity-60"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${rechecking ? 'animate-spin' : ''}`} />
                        {rechecking ? 'Checking Availability…' : 'Check Availability Again'}
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="visitor-name"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    Full Name *
                  </label>
                  <input
                    id="visitor-name"
                    type="text"
                    required
                    value={visitorName}
                    onChange={(e) => setVisitorName(e.target.value)}
                    placeholder="e.g. Laura Martínez"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>

                <div className="space-y-2">
                  <span className="block text-xs font-semibold text-slate-700">
                    Vehicle Type
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {VEHICLE_TYPE_OPTIONS.map((option) => {
                      const active = vehicleType === option.id;
                      const Icon = option.icon;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => setVehicleType(option.id)}
                          aria-pressed={active}
                          className={`flex flex-col items-center rounded-xl border px-2.5 py-2.5 text-center transition ${
                            active
                              ? 'border-rewe-navy bg-rewe-navy text-white shadow-sm'
                              : 'border-slate-200 bg-rewe-surface text-rewe-midnight hover:border-rewe-navy/40 hover:bg-rewe-ice/50'
                          }`}
                        >
                          <Icon
                            className={`h-4 w-4 ${active ? 'text-rewe-lime' : 'text-rewe-navy'}`}
                          />
                          <span className="mt-1 text-xs font-bold leading-tight">
                            {option.label}
                          </span>
                          <span
                            className={`mt-0.5 text-[10px] ${
                              active ? 'text-rewe-ice' : 'text-slate-500'
                            }`}
                          >
                            {option.hint}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {vehicleType === 'ev' && (
                    <p className="text-[11px] font-medium text-emerald-700">
                      EV bays (PTA-01 / PTA-02) follow a 4-hour charging turnaround policy.
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="visitor-plate-0"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Vehicle License Plate(s) *
                    </label>
                    {plates.length < 2 && (
                      <button
                        type="button"
                        onClick={handleAddSecondPlate}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-rewe-navy hover:underline"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add second plate
                      </button>
                    )}
                  </div>

                  {plates.map((plate, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Car className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input
                          id={`visitor-plate-${index}`}
                          type="text"
                          required={index === 0}
                          value={plate}
                          onChange={(e) => handlePlateChange(index, e.target.value)}
                          placeholder={index === 0 ? '1234ABC' : '5678XYZ (optional)'}
                          className="w-full rounded-xl border border-slate-300 py-2.5 pl-10 pr-3 font-mono text-sm font-semibold uppercase tracking-wider text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                        />
                      </div>
                      {index === 1 && (
                        <button
                          type="button"
                          onClick={handleRemoveSecondPlate}
                          aria-label="Remove second plate"
                          className="rounded-xl border border-slate-200 p-2.5 text-slate-400 hover:bg-slate-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  ))}
                  <p className="text-[11px] text-slate-400">
                    Used by the Málaga TechPark PTA barrier camera for automatic entry.
                  </p>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="visitor-email"
                      className="mb-1 block text-xs font-semibold text-slate-700"
                    >
                      Email <span className="font-normal text-slate-400">(optional)</span>
                    </label>
                    <input
                      id="visitor-email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@company.com"
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="visitor-company"
                      className="mb-1 block text-xs font-semibold text-slate-700"
                    >
                      Company <span className="font-normal text-slate-400">(optional)</span>
                    </label>
                    <input
                      id="visitor-company"
                      type="text"
                      value={company}
                      onChange={(e) => setCompany(e.target.value)}
                      placeholder="Partner GmbH"
                      className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                    />
                  </div>
                </div>

                {submitError && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                    {submitError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-full bg-rewe-navy px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-rewe-navyLight active:scale-[0.99] disabled:opacity-60"
                >
                  {submitting ? 'Confirming Spot…' : 'Confirm Parking Reservation'}
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
