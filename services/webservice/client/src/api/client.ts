import { getFirebaseIdToken } from '../auth/firebase';
import type {
  AuthMeResponse,
  AuthUser,
  CreateInviteInput,
  CreateReservationInput,
  EmployeePass,
  NotificationConfig,
  NotificationLogEntry,
  ParkingStatus,
  PublicInviteLookup,
  RedeemInviteInput,
  Reservation,
  ReservationTab,
  UserRole,
  VisitorInvite,
} from '../types/parking';

export class ApiError extends Error {
  status: number;
  payload?: Record<string, unknown>;

  constructor(message: string, status: number, payload?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = !path.startsWith('/api/public/') ? await getFirebaseIdToken() : null;
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }

  if (!res.ok) {
    const obj = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
    const message =
      (typeof obj.error === 'string' && obj.error) ||
      (typeof obj.message === 'string' && obj.message) ||
      (typeof obj.reason === 'string' && obj.reason) ||
      `Request failed (${res.status})`;
    throw new ApiError(message, res.status, obj);
  }

  return data as T;
}

export const parkingApi = {
  getStatus(site?: string): Promise<ParkingStatus> {
    const qs = site ? `?site=${encodeURIComponent(site)}` : '';
    return request<ParkingStatus>(`/api/status${qs}`);
  },

  syncStatus(site?: string): Promise<ParkingStatus> {
    const qs = site ? `?site=${encodeURIComponent(site)}` : '';
    return request<ParkingStatus>(`/api/status/sync${qs}`, { method: 'POST' });
  },

  async updateMockConfig(input: { totalSpots?: number; simulateFull?: boolean }): Promise<ParkingStatus> {
    const res = await request<ParkingStatus | { status: ParkingStatus }>('/api/mock/config', {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
    if ('status' in res && res.status && typeof res.status === 'object') {
      return res.status;
    }
    return res as ParkingStatus;
  },

  async getPasses(q = '', options?: { refresh?: boolean; site?: string }): Promise<EmployeePass[]> {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (options?.refresh) params.set('refresh', 'true');
    if (options?.site) params.set('site', options.site);
    const qs = params.toString();
    const res = await request<{ passes: EmployeePass[] }>(`/api/passes${qs ? `?${qs}` : ''}`);
    return res.passes;
  },

  togglePassPresence(id: string): Promise<{ pass: EmployeePass; status: ParkingStatus }> {
    return request<{ pass: EmployeePass; status: ParkingStatus }>(
      `/api/passes/${encodeURIComponent(id)}/toggle-presence`,
      { method: 'POST' }
    );
  },

  async getReservations(
    tab: ReservationTab = 'today',
    q = '',
    options?: { refresh?: boolean; site?: string }
  ): Promise<Reservation[]> {
    const params = new URLSearchParams();
    params.set('tab', tab);
    if (q.trim()) params.set('q', q.trim());
    if (options?.refresh) params.set('refresh', 'true');
    if (options?.site) params.set('site', options.site);
    const res = await request<{ reservations: Reservation[] }>(
      `/api/reservations?${params.toString()}`
    );
    return res.reservations;
  },

  createReservation(
    input: CreateReservationInput
  ): Promise<{ reservation: Reservation; status: ParkingStatus }> {
    return request<{ reservation: Reservation; status: ParkingStatus }>('/api/reservations', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteReservation(id: string): Promise<{ ok: boolean; status: ParkingStatus }> {
    return request<{ ok: boolean; status: ParkingStatus }>(
      `/api/reservations/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    );
  },

  async getInvites(): Promise<VisitorInvite[]> {
    const res = await request<{ invites: VisitorInvite[] }>('/api/invites');
    return res.invites;
  },

  async createInvite(input: CreateInviteInput): Promise<VisitorInvite> {
    const res = await request<{ invite: VisitorInvite }>('/api/invites', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.invite;
  },

  revokeInvite(token: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/api/invites/${encodeURIComponent(token)}`, {
      method: 'DELETE',
    });
  },

  getPublicInvite(token: string): Promise<PublicInviteLookup> {
    return request<PublicInviteLookup>(`/api/public/invites/${encodeURIComponent(token)}`);
  },

  redeemPublicInvite(
    token: string,
    input: RedeemInviteInput
  ): Promise<{ reservation: Reservation; invite: VisitorInvite }> {
    return request<{ reservation: Reservation; invite: VisitorInvite }>(
      `/api/public/invites/${encodeURIComponent(token)}/reserve`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
  },

  getAuthMe(): Promise<AuthMeResponse> {
    return request<AuthMeResponse>('/api/auth/me');
  },

  async login(email: string, password: string): Promise<AuthUser> {
    const res = await request<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    return res.user;
  },

  logout(): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    });
  },

  async switchProfile(role: UserRole): Promise<AuthUser> {
    const res = await request<{ user: AuthUser }>('/api/auth/switch-profile', {
      method: 'POST',
      body: JSON.stringify({ role }),
    });
    return res.user;
  },

  async getNotificationConfig(): Promise<NotificationConfig> {
    const res = await request<NotificationConfig | { config: NotificationConfig }>(
      '/api/notifications/config'
    );
    if ('config' in res && res.config) {
      return res.config;
    }
    return res as NotificationConfig;
  },

  async updateNotificationConfig(config: NotificationConfig): Promise<NotificationConfig> {
    const res = await request<NotificationConfig | { config: NotificationConfig }>(
      '/api/notifications/config',
      {
        method: 'PUT',
        body: JSON.stringify(config),
      }
    );
    if ('config' in res && res.config) {
      return res.config;
    }
    return res as NotificationConfig;
  },

  async testNotifications(input: {
    channel?: 'all' | 'teams' | 'email';
    simulateFull?: boolean;
  }): Promise<NotificationLogEntry[]> {
    const res = await request<{ results: NotificationLogEntry[] }>('/api/notifications/test', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return res.results;
  },

  async getNotificationHistory(): Promise<NotificationLogEntry[]> {
    const res = await request<{ history: NotificationLogEntry[] }>('/api/notifications/history');
    return res.history;
  },
};
