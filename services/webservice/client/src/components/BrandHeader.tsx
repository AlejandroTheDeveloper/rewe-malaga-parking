import { LogOut, RefreshCw, ShieldCheck } from 'lucide-react';
import type { ParkingStatus } from '../types/parking';
import { formatRelativeTime } from '../utils/format';
import { ReweDigitalLogo } from './ReweDigitalLogo';

interface BrandHeaderProps {
  status: ParkingStatus | null;
  syncing: boolean;
  onSync: () => void;
  userEmail?: string | null;
  onLogout?: () => void;
}

export function BrandHeader({ status, syncing, onSync, userEmail, onLogout }: BrandHeaderProps) {
  const isMock = status?.mode !== 'live';
  const modeLabel = isMock ? 'Mock Portal' : 'Live Equinsa';
  const syncedText = status ? formatRelativeTime(status.lastSyncedAt) : 'connecting…';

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
                Málaga TechPark PTA
              </span>
            </div>
            <p className="text-xs text-rewe-muted">
              {status?.tenant || 'REWE digital Spain'} ·{' '}
              <span className="font-medium text-white/90">
                {userEmail || status?.portalAccount || 'malaga.office@rewe-digital.es'}
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-rewe-midnight/70 px-3 py-1.5 text-xs font-medium text-white/90"
            title={status?.lastSyncedAt ? `Last synced: ${status.lastSyncedAt}` : undefined}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                status ? (isMock ? 'bg-rewe-lime' : 'bg-emerald-400') : 'bg-slate-400'
              }`}
            />
            <span>
              {modeLabel} · Synced {syncedText}
            </span>
          </div>

          <button
            type="button"
            onClick={onSync}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 rounded-full bg-rewe-lime px-4 py-1.5 text-xs font-bold text-rewe-navy shadow-sm transition hover:bg-rewe-limeHover active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>{syncing ? 'Syncing…' : 'Sync Now'}</span>
          </button>

          {onLogout && (
            <button
              type="button"
              onClick={onLogout}
              title="Sign out"
              className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/5 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-white/15 active:scale-[0.99]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
