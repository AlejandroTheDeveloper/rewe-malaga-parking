import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  CalendarDays,
  IdCard,
  LayoutDashboard,
  Link2,
} from 'lucide-react';
import { ApiError, parkingApi } from '../api/client';
import {
  initFirebaseAuth,
  logoutFirebase,
  subscribeAuthState,
} from '../auth/firebase';
import { AuditOpsTab } from '../components/AuditOpsTab';
import { BrandHeader } from '../components/BrandHeader';
import { EmployeePassesTab } from '../components/EmployeePassesTab';
import { NotificationsTab } from '../components/NotificationsTab';
import { OpsCopilotDrawer } from '../components/OpsCopilotDrawer';
import { OverviewTab } from '../components/OverviewTab';
import { ReservationsTab } from '../components/ReservationsTab';
import { VisitorLinksTab } from '../components/VisitorLinksTab';
import { CommuterPage } from './CommuterPage';
import { LoginPage } from './LoginPage';
import type {
  AuthUser,
  CreateInviteInput,
  CreateReservationInput,
  EmployeePass,
  ParkingStatus,
  Reservation,
  ReservationTab,
  UserRole,
  VisitorInvite,
} from '../types/parking';

type AdminSection = 'overview' | 'links' | 'passes' | 'reservations' | 'alerts' | 'audit';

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
  { id: 'alerts', label: 'Notifications Center', sublabel: 'Teams', icon: Bell },
  { id: 'audit', label: 'Audit & Ops', sublabel: 'Ready', icon: Activity },
];

export function AdminPage() {
  const [authChecked, setAuthChecked] = useState(false);
  const [firebaseEnabled, setFirebaseEnabled] = useState(false);
  const [demoSwitchEnabled, setDemoSwitchEnabled] = useState(true);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [adminViewMode, setAdminViewMode] = useState<'admin' | 'user'>('admin');
  const [switchingRole, setSwitchingRole] = useState(false);
  const [activeSiteId, setActiveSiteId] = useState<string | undefined>(undefined);
  const [copilotOpen, setCopilotOpen] = useState(false);

  const [section, setSection] = useState<AdminSection>('overview');
  const [userSection, setUserSection] = useState<'availability' | 'alerts'>('availability');
  const [status, setStatus] = useState<ParkingStatus | null>(null);
  const [passes, setPasses] = useState<EmployeePass[]>([]);
  const [invites, setInvites] = useState<VisitorInvite[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [reservationTab, setReservationTab] = useState<ReservationTab>('today');

  const [loadingData, setLoadingData] = useState(false);
  const [loadingReservations, setLoadingReservations] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [busyPassId, setBusyPassId] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const handleApiError = useCallback((err: unknown, fallback: string) => {
    if (err instanceof ApiError && err.status === 401) {
      setAuthUser(null);
      setStatus(null);
      setPasses([]);
      setInvites([]);
      setReservations([]);
      return;
    }
    setBannerError(err instanceof Error ? err.message : fallback);
  }, []);

  const loadForRole = useCallback(
    async (user: AuthUser, resTab: ReservationTab, siteId?: string) => {
      setLoadingData(true);
      setBannerError(null);
      try {
        if (user.role === 'user') {
          // Strict privacy isolation: never call admin-only endpoints for normal user
          setPasses([]);
          setInvites([]);
          setReservations([]);
          const statusData = await parkingApi.getStatus(siteId);
          setStatus(statusData);
          if (!siteId && statusData.activeSiteId) setActiveSiteId(statusData.activeSiteId);
          return;
        }

        const [statusData, passesData, invitesData, reservationsData] = await Promise.all([
          parkingApi.getStatus(siteId),
          parkingApi.getPasses('', { site: siteId }),
          parkingApi.getInvites(),
          parkingApi.getReservations(resTab, '', { site: siteId }),
        ]);
        setStatus(statusData);
        if (!siteId && statusData.activeSiteId) setActiveSiteId(statusData.activeSiteId);
        setPasses(passesData);
        setInvites(invitesData);
        setReservations(reservationsData);
      } catch (err) {
        handleApiError(
          err,
          'Unable to reach REWE ParkingTA API. Check that the backend server is running.'
        );
      } finally {
        setLoadingData(false);
      }
    },
    [handleApiError]
  );

  const resolveSession = useCallback(async () => {
    const me = await parkingApi.getAuthMe();
    setDemoSwitchEnabled(me.demoSwitchEnabled);
    if (typeof me.firebaseAuthEnabled === 'boolean') {
      setFirebaseEnabled(me.firebaseAuthEnabled);
    }
    if (me.authenticated && me.user) {
      setAuthUser(me.user);
      await loadForRole(me.user, 'today');
    } else {
      setAuthUser(null);
    }
  }, [loadForRole]);

  useEffect(() => {
    let active = true;
    let unsubscribeFirebase = () => {};

    const init = async () => {
      try {
        const fbState = await initFirebaseAuth();
        if (!active) return;
        setFirebaseEnabled(fbState.enabled);

        if (fbState.enabled) {
          unsubscribeFirebase = subscribeAuthState(() => {
            if (!active) return;
            void resolveSession()
              .catch((err) => {
                if (active) setBannerError(err instanceof Error ? err.message : 'Auth check failed.');
              })
              .finally(() => {
                if (active) setAuthChecked(true);
              });
          });
        } else {
          await resolveSession();
          if (active) setAuthChecked(true);
        }
      } catch (err) {
        if (active) {
          setBannerError(err instanceof Error ? err.message : 'Unable to check authentication.');
          setAuthChecked(true);
        }
      }
    };

    void init();
    return () => {
      active = false;
      unsubscribeFirebase();
    };
  }, [resolveSession]);

  const handleCredentialLogin = async (email: string, password: string): Promise<AuthUser> => {
    const user = await parkingApi.login(email, password);
    setAuthUser(user);
    setAdminViewMode('admin');
    setSection('overview');
    setUserSection('availability');
    await loadForRole(user, reservationTab, activeSiteId);
    return user;
  };

  const handleSwitchProfile = async (role: UserRole): Promise<AuthUser> => {
    setSwitchingRole(true);
    setBannerError(null);
    try {
      const user = await parkingApi.switchProfile(role);
      setAuthUser(user);
      setAdminViewMode('admin');
      setSection('overview');
      setUserSection('availability');
      await loadForRole(user, reservationTab, activeSiteId);
      return user;
    } catch (err) {
      handleApiError(err, 'Failed to switch profile.');
      throw err;
    } finally {
      setSwitchingRole(false);
    }
  };

  const handleChangeSite = async (nextSiteId: string) => {
    setActiveSiteId(nextSiteId);
    if (authUser) {
      await loadForRole(authUser, reservationTab, nextSiteId);
    }
  };

  const handleSimulateFull = async (simulateFull: boolean) => {
    setBannerError(null);
    try {
      const nextStatus = await parkingApi.updateMockConfig({ simulateFull });
      setStatus(nextStatus);
    } catch (err) {
      handleApiError(err, 'Failed to update capacity simulator.');
    }
  };

  const handleLogout = async () => {
    setBannerError(null);
    try {
      await Promise.all([parkingApi.logout(), logoutFirebase()]);
    } finally {
      setAuthUser(null);
      setStatus(null);
      setPasses([]);
      setInvites([]);
      setReservations([]);
      setSection('overview');
      setUserSection('availability');
    }
  };

  const handleSync = async () => {
    if (!authUser) return;
    setSyncing(true);
    setBannerError(null);
    try {
      if (authUser.role === 'admin') {
        const [nextStatus, passesData, invitesData, reservationsData] = await Promise.all([
          parkingApi.syncStatus(activeSiteId),
          parkingApi.getPasses('', { refresh: true, site: activeSiteId }),
          parkingApi.getInvites(),
          parkingApi.getReservations(reservationTab, '', { refresh: true, site: activeSiteId }),
        ]);
        setStatus(nextStatus);
        setPasses(passesData);
        setInvites(invitesData);
        setReservations(reservationsData);
      } else {
        const nextStatus = await parkingApi.syncStatus(activeSiteId);
        setStatus(nextStatus);
      }
    } catch (err) {
      handleApiError(err, 'Sync failed.');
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
      handleApiError(err, 'Failed to toggle pass presence.');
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
      handleApiError(err, 'Failed to update total spots.');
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
      handleApiError(err, 'Failed to revoke invite.');
    }
  };

  const handleChangeReservationTab = async (tab: ReservationTab) => {
    setReservationTab(tab);
    setLoadingReservations(true);
    try {
      const list = await parkingApi.getReservations(tab, '', { refresh: true });
      setReservations(list);
    } catch (err) {
      handleApiError(err, 'Failed to load reservations.');
    } finally {
      setLoadingReservations(false);
    }
  };

  const handleRefreshReservations = async () => {
    setLoadingReservations(true);
    setBannerError(null);
    try {
      const [list, nextStatus] = await Promise.all([
        parkingApi.getReservations(reservationTab, '', { refresh: true }),
        parkingApi.getStatus(),
      ]);
      setReservations(list);
      setStatus(nextStatus);
    } catch (err) {
      handleApiError(err, 'Failed to refresh reservations from portal.');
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
      handleApiError(err, 'Failed to cancel reservation.');
    }
  };

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-rewe-surface px-4 text-sm font-medium text-slate-500">
        Loading REWE ParkingTA…
      </div>
    );
  }

  if (!authUser) {
    return (
      <LoginPage
        firebaseEnabled={firebaseEnabled}
        demoSwitchEnabled={demoSwitchEnabled}
        onCredentialLogin={handleCredentialLogin}
        onSwitchProfile={handleSwitchProfile}
      />
    );
  }

  const effectiveView: 'admin' | 'user' =
    authUser.role === 'admin' ? adminViewMode : 'user';

  // Normal User View (or Admin previewing User View): Commuter Availability + Personal Notifications
  if (effectiveView === 'user') {
    return (
      <div className="min-h-screen bg-rewe-surface">
        <BrandHeader
          status={status}
          user={authUser}
          effectiveView={effectiveView}
          demoSwitchEnabled={demoSwitchEnabled}
          syncing={syncing}
          switchingRole={switchingRole}
          activeSiteId={activeSiteId}
          onChangeView={setAdminViewMode}
          onChangeSite={(id) => void handleChangeSite(id)}
          onSync={handleSync}
          onSwitchRole={handleSwitchProfile}
          onLogout={handleLogout}
        />

        <main className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6">
          <div
            role="tablist"
            aria-label="User views"
            className="inline-flex rounded-full border border-slate-200 bg-white p-1 shadow-sm"
          >
            <button
              type="button"
              role="tab"
              aria-selected={userSection === 'availability'}
              onClick={() => setUserSection('availability')}
              className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition ${
                userSection === 'availability'
                  ? 'bg-rewe-navy text-white shadow-sm'
                  : 'text-slate-600 hover:bg-rewe-ice/50 hover:text-rewe-navy'
              }`}
            >
              <LayoutDashboard className={`h-4 w-4 ${userSection === 'availability' ? 'text-rewe-lime' : ''}`} />
              Commuter Availability
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={userSection === 'alerts'}
              onClick={() => setUserSection('alerts')}
              className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition ${
                userSection === 'alerts'
                  ? 'bg-rewe-navy text-white shadow-sm'
                  : 'text-slate-600 hover:bg-rewe-ice/50 hover:text-rewe-navy'
              }`}
            >
              <Bell className={`h-4 w-4 ${userSection === 'alerts' ? 'text-rewe-lime' : ''}`} />
              Notifications &amp; Alerts
            </button>
          </div>

          {bannerError && (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
              {bannerError}
            </div>
          )}

          {userSection === 'alerts' ? (
            <NotificationsTab />
          ) : loadingData && !status ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-500 shadow-sm">
              Loading parking availability…
            </div>
          ) : (
            <CommuterPage
              status={status}
              syncing={syncing}
              onSync={handleSync}
              onOpenAlerts={() => setUserSection('alerts')}
            />
          )}
        </main>
      </div>
    );
  }

  // Admin View
  return (
    <div className="min-h-screen bg-rewe-surface">
      <BrandHeader
        status={status}
        user={authUser}
        effectiveView={effectiveView}
        demoSwitchEnabled={demoSwitchEnabled}
        syncing={syncing}
        switchingRole={switchingRole}
        activeSiteId={activeSiteId}
        onChangeView={setAdminViewMode}
        onChangeSite={(id) => void handleChangeSite(id)}
        onOpenCopilot={() => setCopilotOpen(true)}
        onSync={handleSync}
        onSwitchRole={handleSwitchProfile}
        onLogout={handleLogout}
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
            <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
              {bannerError}
            </div>
          )}

          {loadingData && !status ? (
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
                  onSimulateFull={handleSimulateFull}
                  onStatusUpdated={setStatus}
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
                  mode={status?.mode}
                  busyPassId={busyPassId}
                  onTogglePresence={handleTogglePassPresence}
                />
              )}

              {section === 'reservations' && (
                <ReservationsTab
                  reservations={reservations}
                  activeTab={reservationTab}
                  loading={loadingReservations}
                  mode={status?.mode}
                  allowLiveWrites={status?.allowLiveWrites}
                  onChangeTab={handleChangeReservationTab}
                  onRefresh={handleRefreshReservations}
                  onCreateReservation={handleCreateReservation}
                  onCancelReservation={handleCancelReservation}
                />
              )}

              {section === 'alerts' && <NotificationsTab />}

              {section === 'audit' && <AuditOpsTab />}
            </>
          )}
        </main>
      </div>

      <OpsCopilotDrawer
        open={copilotOpen}
        onClose={() => setCopilotOpen(false)}
        onDataChanged={() => {
          if (authUser) {
            void loadForRole(authUser, reservationTab, activeSiteId);
          }
        }}
      />
    </div>
  );
}
