import { getFirebaseIdToken } from '../auth/firebase';
import type {
  CreateInviteInput,
  CreateReservationInput,
  EmployeePass,
  ParkingStatus,
  PublicInviteLookup,
  RedeemInviteInput,
  Reservation,
  ReservationTab,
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
  getStatus(): Promise<ParkingStatus> {
    return request<ParkingStatus>('/api/status');
  },

  syncStatus(): Promise<ParkingStatus> {
    return request<ParkingStatus>('/api/status/sync', { method: 'POST' });
  },

  async updateMockConfig(input: { totalSpots?: number }): Promise<ParkingStatus> {
    const res = await request<ParkingStatus | { status: ParkingStatus }>('/api/mock/config', {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
    if ('status' in res && res.status && typeof res.status === 'object') {
      return res.status;
    }
    return res as ParkingStatus;
  },

  async getPasses(q = ''): Promise<EmployeePass[]> {
    const params = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
    const res = await request<{ passes: EmployeePass[] }>(`/api/passes${params}`);
    return res.passes;
  },

  togglePassPresence(id: string): Promise<{ pass: EmployeePass; status: ParkingStatus }> {
    return request<{ pass: EmployeePass; status: ParkingStatus }>(
      `/api/passes/${encodeURIComponent(id)}/toggle-presence`,
      { method: 'POST' }
    );
  },

  async getReservations(tab: ReservationTab = 'today', q = ''): Promise<Reservation[]> {
    const params = new URLSearchParams();
    params.set('tab', tab);
    if (q.trim()) params.set('q', q.trim());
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
};
