import {
  ArrowLeftRight,
  Bot,
  Eye,
  Lock,
  LogOut,
  MapPin,
  RefreshCw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import type { AuthUser, ParkingStatus, UserRole } from '../types/parking';
import { formatRelativeTime } from '../utils/format';
import { ReweDigitalLogo } from './ReweDigitalLogo';

interface BrandHeaderProps {
  status: ParkingStatus | null;
  user: AuthUser;
  effectiveView: 'admin' | 'user';
  demoSwitchEnabled: boolean;
  syncing: boolean;
  switchingRole: boolean;
  activeSiteId?: string;
  onChangeView: (view: 'admin' | 'user') => void;
  onChangeSite?: (siteId: string) => void;
  onOpenCopilot?: () => void;
  onSync: () => void;
  onSwitchRole: (role: UserRole) => void;
  onLogout: () => void;
}

export function BrandHeader({
  status,
  user,
  effectiveView,
  demoSwitchEnabled,
  syncing,
  switchingRole,
  activeSiteId,
  onChangeView,
  onChangeSite,
  onOpenCopilot,
  onSync,
  onSwitchRole,
  onLogout,
}: BrandHeaderProps) {
  const isLive = status?.mode === 'reader' || status?.mode === 'live' || status?.mode === 'simulator';
  const modeTag =
    status?.mode === 'simulator'
      ? 'SIMULATOR'
      : isLive
        ? 'LIVE EQUINSA'
        : 'MOCK PORTAL';
  const writePolicyTag = isLive
    ? status?.allowLiveWrites
      ? 'LIVE WRITES ON'
      : 'READ-ONLY OVERLAY'
    : 'SANDBOX';
  const extractionTag = status?.extractionMethod || (isLive ? 'equinsa-api' : 'mock');
  const syncedText = status ? formatRelativeTime(status.lastSyncedAt) : 'connecting…';
  const isReadOnly = isLive && status?.allowLiveWrites === false;
  const isLiveWritesOn = isLive && status?.allowLiveWrites === true;
  const isAdminAccount = user.role === 'admin';
  const isAdminView = effectiveView === 'admin';
  const nextRole: UserRole = isAdminAccount ? 'user' : 'admin';
  const sites = status?.sites ?? [];

  return (
    <header className="sticky top-0 z-30 border-b border-white/10 bg-rewe-navy text-white shadow-sm">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
        <div className="flex items-center gap-3.5">
          <ReweDigitalLogo variant="dark-bg" />
          <div className="h-7 w-px bg-white/15" aria-hidden="true" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-bold tracking-tight text-white sm:text-lg">
                Parking<span className="text-rewe-lime">TA</span>
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-rewe-lime/35 bg-rewe-lime/15 px-2.5 py-0.5 text-[11px] font-semibold text-rewe-lime">
                <ShieldCheck className="h-3 w-3" />
                {status?.siteName || 'Málaga TechPark PTA'}
              </span>
              {sites.length > 0 && onChangeSite && (
                <label className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white">
                  <MapPin className="h-3 w-3 text-rewe-lime" />
                  <select
                    aria-label="Select parking site"
                    value={activeSiteId || status?.activeSiteId || sites[0]?.id}
                    onChange={(e) => onChangeSite(e.target.value)}
                    className="bg-transparent text-[11px] font-semibold text-white focus:outline-none"
                  >
                    {sites.map((s) => (
                      <option key={s.id} value={s.id} className="bg-rewe-navy text-white">
                        {s.id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <p className="text-xs text-rewe-muted">
              {status?.tenant || 'REWE digital Spain'}
              {isAdminView && status?.portalAccount ? (
                <span className="font-medium text-white/85"> · {status.portalAccount}</span>
              ) : null}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-rewe-midnight/70 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-white/90"
            title={status?.lastSyncedAt ? `Last synced: ${status.lastSyncedAt}` : undefined}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                status ? (isLive ? 'bg-emerald-400' : 'bg-rewe-lime') : 'bg-slate-400'
              }`}
            />
            <span>
              {modeTag} · {writePolicyTag} · <span className="font-mono text-rewe-lime">{extractionTag}</span> · {syncedText}
            </span>
          </div>

          {isAdminView && isLiveWritesOn && (
            <div
              className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/20 px-2.5 py-1.5 text-xs font-semibold text-emerald-200"
              title="Reservations write directly to the live Equinsa portal"
            >
              <Zap className="h-3 w-3" />
              <span>Live writes ON</span>
            </div>
          )}

          {isAdminView && isReadOnly && (
            <div
              className="hidden items-center gap-1 rounded-full border border-white/15 bg-white/10 px-2.5 py-1.5 text-xs font-medium text-rewe-ice xl:inline-flex"
              title="Live portal records are protected; visitor bookings use safe local overlay"
            >
              <Lock className="h-3 w-3" />
              <span>Overlay Safe</span>
            </div>
          )}

          {isAdminAccount && isAdminView && onOpenCopilot && (
            <button
              type="button"
              onClick={onOpenCopilot}
              className="inline-flex items-center gap-1.5 rounded-full border border-rewe-lime/50 bg-rewe-lime/15 px-3.5 py-1.5 text-xs font-bold text-rewe-lime transition hover:bg-rewe-lime/25 active:scale-[0.99]"
            >
              <Bot className="h-3.5 w-3.5" />
              <span>Ops Copilot</span>
            </button>
          )}

          <button
            type="button"
            onClick={onSync}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 rounded-full bg-rewe-lime px-4 py-1.5 text-xs font-bold text-rewe-navy shadow-sm transition hover:bg-rewe-limeHover active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Syncing…' : 'Sync Now'}</span>
          </button>

          <div className="flex flex-wrap items-center gap-2 border-l border-white/15 pl-2.5">
            {isAdminAccount && (
              <div
                role="group"
                aria-label="Select portal view mode"
                className="inline-flex items-center rounded-full border border-white/20 bg-rewe-midnight/80 p-0.5"
              >
                <button
                  type="button"
                  onClick={() => onChangeView('admin')}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider transition ${
                    effectiveView === 'admin'
                      ? 'bg-rewe-lime text-rewe-navy shadow-sm'
                      : 'text-white/80 hover:text-white'
                  }`}
                >
                  <ShieldCheck className="h-3 w-3" />
                  <span>Admin View</span>
                </button>
                <button
                  type="button"
                  onClick={() => onChangeView('user')}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider transition ${
                    effectiveView === 'user'
                      ? 'bg-rewe-ice text-rewe-navy shadow-sm'
                      : 'text-white/80 hover:text-white'
                  }`}
                >
                  <Eye className="h-3 w-3" />
                  <span>User View</span>
                </button>
              </div>
            )}

            <div className="hidden items-center gap-1.5 sm:inline-flex">
              <span className="text-xs font-medium text-white/90">{user.name || user.email}</span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider ${
                  isAdminAccount
                    ? 'bg-rewe-lime text-rewe-navy'
                    : 'bg-rewe-ice text-rewe-navy'
                }`}
              >
                {isAdminAccount ? 'Admin' : 'User'}
              </span>
            </div>

            {demoSwitchEnabled && (
              <button
                type="button"
                disabled={switchingRole}
                onClick={() => onSwitchRole(nextRole)}
                className="inline-flex items-center gap-1 rounded-full border border-white/25 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20 disabled:opacity-60"
                title="Switch authenticated session role in Local Preview Mode"
              >
                <ArrowLeftRight className="h-3.5 w-3.5 text-rewe-lime" />
                <span>{isAdminAccount ? 'Switch to Employee' : 'Switch to Admin'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onLogout}
              title="Sign Out"
              className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/15 active:scale-[0.99]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
