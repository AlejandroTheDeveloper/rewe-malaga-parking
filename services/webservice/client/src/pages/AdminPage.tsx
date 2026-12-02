import { useCallback, useEffect, useState } from 'react';
import {
  CalendarDays,
  IdCard,
  LayoutDashboard,
  Link2,
} from 'lucide-react';
import { parkingApi } from '../api/client';
import { BrandHeader } from '../components/BrandHeader';
import { EmployeePassesTab } from '../components/EmployeePassesTab';
import { OverviewTab } from '../components/OverviewTab';
import { ReservationsTab } from '../components/ReservationsTab';
import { VisitorLinksTab } from '../components/VisitorLinksTab';
import type {
  CreateInviteInput,
  CreateReservationInput,
  EmployeePass,
  ParkingStatus,
  Reservation,
  ReservationTab,
  VisitorInvite,
} from '../types/parking';

type AdminSection = 'overview' | 'links' | 'passes' | 'reservations';

const NAV_ITEMS: {
  id: AdminSection;
  label: string;
  sublabel?: string;
  icon: typeof LayoutDashboard;
}[] = [
  { id: 'overview', label: 'Overview & Spots', icon: LayoutDashboard },
  { id: 'links', label: 'Visitor Links', sublabel: 'Send Link', icon: Link2 },
  { id: 'passes', label: 'Employee Passes', sublabel: 'Pases', icon: IdCard },
  { id: 'reservations', label: 'Reservations', sublabel: 'Reservas', icon: CalendarDays },
];

interface AdminPageProps {
  userEmail?: string | null;
  onLogout?: () => void;
}

export function AdminPage({ userEmail, onLogout }: AdminPageProps) {
  const [section, setSection] = useState<AdminSection>('overview');
  const [status, setStatus] = useState<ParkingStatus | null>(null);
  const [passes, setPasses] = useState<EmployeePass[]>([]);
  const [invites, setInvites] = useState<VisitorInvite[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [reservationTab, setReservationTab] = useState<ReservationTab>('today');

  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingReservations, setLoadingReservations] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [busyPassId, setBusyPassId] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const loadAll = useCallback(async (resTab: ReservationTab) => {
    setBannerError(null);
    try {
      const [statusData, passesData, invitesData, reservationsData] = await Promise.all([
        parkingApi.getStatus(),
        parkingApi.getPasses(),
        parkingApi.getInvites(),
        parkingApi.getReservations(resTab),
      ]);
      setStatus(statusData);
      setPasses(passesData);
      setInvites(invitesData);
      setReservations(reservationsData);
    } catch (err) {
      setBannerError(
        err instanceof Error
          ? err.message
          : 'Unable to reach REWE ParkingTA API. Check that the backend server is running.'
      );
    } finally {
      setLoadingInitial(false);
    }
  }, []);

  useEffect(() => {
    void loadAll('today');
  }, [loadAll]);

  const handleSync = async () => {
    setSyncing(true);
    setBannerError(null);
    try {
      const nextStatus = await parkingApi.syncStatus();
      setStatus(nextStatus);
      const [passesData, invitesData, reservationsData] = await Promise.all([
        parkingApi.getPasses(),
        parkingApi.getInvites(),
        parkingApi.getReservations(reservationTab),
      ]);
      setPasses(passesData);
      setInvites(invitesData);
      setReservations(reservationsData);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const handleTogglePassPresence = async (passId: string) => {
    setBusyPassId(passId);
    setBannerError(null);
    try {
      const { pass, status: nextStatus } = await parkingApi.togglePassPresence(passId);
      setPasses((prev) => prev.map((p) => (p.id === pass.id ? pass : p)));
      setStatus(nextStatus);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to toggle pass presence.');
    } finally {
      setBusyPassId(null);
    }
  };

  const handleUpdateTotalSpots = async (totalSpots: number) => {
    setBannerError(null);
    try {
      const nextStatus = await parkingApi.updateMockConfig({ totalSpots });
      setStatus(nextStatus);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to update total spots.');
    }
  };

  const handleCreateInvite = async (input: CreateInviteInput) => {
    const invite = await parkingApi.createInvite(input);
    setInvites((prev) => [invite, ...prev]);
    return invite;
  };

  const handleRevokeInvite = async (token: string) => {
    setBannerError(null);
    try {
      await parkingApi.revokeInvite(token);
      setInvites((prev) =>
        prev.map((inv) => (inv.token === token ? { ...inv, status: 'revoked' } : inv))
      );
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to revoke invite.');
    }
  };

  const handleChangeReservationTab = async (tab: ReservationTab) => {
    setReservationTab(tab);
    setLoadingReservations(true);
    try {
      const list = await parkingApi.getReservations(tab);
      setReservations(list);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to load reservations.');
    } finally {
      setLoadingReservations(false);
    }
  };

  const handleCreateReservation = async (input: CreateReservationInput) => {
    const { status: nextStatus } = await parkingApi.createReservation(input);
    setStatus(nextStatus);
    const list = await parkingApi.getReservations(reservationTab);
    setReservations(list);
  };

  const handleCancelReservation = async (id: string) => {
    setBannerError(null);
    try {
      const { status: nextStatus } = await parkingApi.deleteReservation(id);
      setStatus(nextStatus);
      setReservations((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to cancel reservation.');
    }
  };

  return (
    <div className="min-h-screen bg-rewe-surface">
      <BrandHeader
        status={status}
        syncing={syncing}
        onSync={handleSync}
        userEmail={userEmail}
        onLogout={onLogout}
      />

      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row">
        {/* Sidebar / Mobile Tab Navigation */}
        <aside className="shrink-0 lg:w-64">
          <nav
            aria-label="Admin sections"
            className="flex gap-1.5 overflow-x-auto pb-1 lg:sticky lg:top-24 lg:flex-col lg:pb-0"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`flex shrink-0 items-center justify-between gap-2 rounded-full px-4 py-2.5 text-left text-sm font-semibold transition lg:rounded-2xl ${
                    active
                      ? 'bg-rewe-navy text-white shadow-sm'
                      : 'bg-white text-slate-700 ring-1 ring-slate-200/80 hover:bg-rewe-ice/60 hover:text-rewe-navy lg:bg-transparent lg:ring-0'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className={`h-4 w-4 ${active ? 'text-rewe-lime' : 'text-slate-500'}`} />
                    <span>{item.label}</span>
                  </span>
                  {item.sublabel && (
                    <span
                      className={`hidden rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide lg:inline-block ${
                        active
                          ? 'bg-rewe-lime/20 text-rewe-lime'
                          : 'bg-slate-200/70 text-slate-600'
                      }`}
                    >
                      {item.sublabel}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Main Content */}
        <main className="min-w-0 flex-1 space-y-4">
          {bannerError && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-800">
              {bannerError}
            </div>
          )}

          {loadingInitial ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500 shadow-sm">
              Connecting to REWE ParkingTA portal…
            </div>
          ) : (
            <>
              {section === 'overview' && (
                <OverviewTab
                  status={status}
                  passes={passes}
                  busyPassId={busyPassId}
                  onTogglePassPresence={handleTogglePassPresence}
                  onUpdateTotalSpots={handleUpdateTotalSpots}
                  onQuickSendLink={() => setSection('links')}
                />
              )}

              {section === 'links' && (
                <VisitorLinksTab
                  invites={invites}
                  onCreateInvite={handleCreateInvite}
                  onRevokeInvite={handleRevokeInvite}
                />
              )}

              {section === 'passes' && (
                <EmployeePassesTab
                  passes={passes}
                  busyPassId={busyPassId}
                  onTogglePresence={handleTogglePassPresence}
                />
              )}

              {section === 'reservations' && (
                <ReservationsTab
                  reservations={reservations}
                  activeTab={reservationTab}
                  loading={loadingReservations}
                  onChangeTab={handleChangeReservationTab}
                  onCreateReservation={handleCreateReservation}
                  onCancelReservation={handleCancelReservation}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
