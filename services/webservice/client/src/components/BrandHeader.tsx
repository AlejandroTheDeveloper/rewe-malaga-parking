import { RefreshCw, ShieldCheck } from 'lucide-react';
import type { ParkingStatus } from '../types/parking';
import { formatRelativeTime } from '../utils/format';

interface BrandHeaderProps {
  status: ParkingStatus | null;
  syncing: boolean;
  onSync: () => void;
}

export function BrandHeader({ status, syncing, onSync }: BrandHeaderProps) {
  const isMock = status?.mode !== 'live';
  const modeLabel = isMock ? 'Mock Portal' : 'Live Equinsa';
  const syncedText = status ? formatRelativeTime(status.lastSyncedAt) : 'connecting…';

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-rewe-red font-extrabold tracking-tight text-white shadow-sm">
            R
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-bold tracking-tight text-slate-900 sm:text-xl">
                REWE <span className="text-rewe-red">ParkingTA</span>
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-rewe-border bg-rewe-light px-2.5 py-0.5 text-xs font-semibold text-rewe-red">
                <ShieldCheck className="h-3.5 w-3.5" />
                Málaga TechPark PTA
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Equinsa Parking Control ·{' '}
              <span className="font-medium text-slate-700">
                {status?.tenant || 'REWE'} ({status?.portalAccount || 'Youssef.Ayad@rewe-group.com'})
              </span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <div
            className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700"
            title={status?.lastSyncedAt ? `Last synced: ${status.lastSyncedAt}` : undefined}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                status ? (isMock ? 'bg-amber-500' : 'bg-emerald-500') : 'bg-slate-300'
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
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin text-rewe-red' : ''}`} />
            <span>{syncing ? 'Syncing…' : 'Sync Now'}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
