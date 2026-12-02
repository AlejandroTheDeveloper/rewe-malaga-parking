const DEFAULT_SITES_FALLBACK = {
  defaultSiteId: 'malaga-equinsa',
  sites: [
    {
      id: 'malaga-equinsa',
      name: 'Málaga TechPark PTA (Equinsa)',
      location: 'Málaga TechPark PTA',
      tenant: 'rewe',
      passType: 'employee-visitor',
      portalType: 'equinsa',
      totalSlots: 20,
      slotPrefix: 'PTA-',
      floors: [-1],
      isDefault: true,
    },
  ],
};

function buildQueryString(entries = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      params.set(key, String(value).trim());
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Hardened HTTP client for communicating with parking-agentic-reader-service
 * (supports internal X-API-Key + Cloud Run OIDC service-to-service IAM tokens,
 * multi-site `?site=` forwarding, and runtime reader telemetry).
 */
class ParkingReaderClient {
  constructor(baseUrl = process.env.PARKING_READER_URL || 'http://localhost:4001') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.cachedOidcToken = null;
    this.cachedOidcExpiresAt = 0;
    this.telemetry = {
      mode: null,
      allowLiveWrites: false,
      extractionMethod: null,
      portalAccount: null,
      tenant: null,
      activeSiteId: DEFAULT_SITES_FALLBACK.defaultSiteId,
      sites: DEFAULT_SITES_FALLBACK.sites.map((s) => ({ ...s })),
      lastSyncedAt: null,
      readerReachable: false,
    };
  }

  getTelemetry() {
    return {
      ...this.telemetry,
      sites: this.telemetry.sites.map((s) => ({ ...s })),
    };
  }

  updateTelemetryFromPayload(payload, siteId) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.mode !== undefined) this.telemetry.mode = payload.mode;
    if (payload.allowLiveWrites !== undefined) {
      this.telemetry.allowLiveWrites = Boolean(payload.allowLiveWrites);
    }
    if (payload.extractionMethod !== undefined) {
      this.telemetry.extractionMethod = payload.extractionMethod;
    }
    if (payload.portalAccount !== undefined) {
      this.telemetry.portalAccount = payload.portalAccount;
    }
    if (payload.tenant !== undefined) {
      this.telemetry.tenant = payload.tenant;
    }
    if (siteId && String(siteId).trim()) {
      this.telemetry.activeSiteId = String(siteId).trim();
    } else if (payload.siteId && String(payload.siteId).trim()) {
      this.telemetry.activeSiteId = String(payload.siteId).trim();
    }
    this.telemetry.lastSyncedAt =
      payload.lastUpdated || payload.lastSyncedAt || new Date().toISOString();
    this.telemetry.readerReachable = true;
  }

  async getCloudRunIdentityToken() {
    if (!process.env.K_SERVICE || !this.baseUrl.startsWith('https://')) {
      return null;
    }
    if (this.cachedOidcToken && Date.now() < this.cachedOidcExpiresAt) {
      return this.cachedOidcToken;
    }
    try {
      const metadataUrl = `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${encodeURIComponent(this.baseUrl)}`;
      const res = await fetch(metadataUrl, {
        headers: { 'Metadata-Flavor': 'Google' },
      });
      if (!res.ok) return null;
      const token = (await res.text()).trim();
      if (token) {
        this.cachedOidcToken = token;
        this.cachedOidcExpiresAt = Date.now() + 45 * 60 * 1000;
        return token;
      }
    } catch {
      // Ignore outside GCP metadata environment
    }
    return null;
  }

  async fetchJson(endpoint, options = {}) {
    const url = `${this.baseUrl}${endpoint}`;
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };

    const apiKey = (process.env.READER_API_KEY || '').trim();
    if (apiKey) {
      headers['X-API-Key'] = apiKey;
    }

    const oidcToken = await this.getCloudRunIdentityToken();
    if (oidcToken) {
      headers['Authorization'] = `Bearer ${oidcToken}`;
    }

    let response;
    try {
      response = await fetch(url, {
        ...options,
        headers,
      });
    } catch (err) {
      this.telemetry.readerReachable = false;
      throw err;
    }

    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }

    if (!response.ok) {
      if (response.status >= 500) {
        this.telemetry.readerReachable = false;
      } else {
        this.telemetry.readerReachable = true;
      }
      const err = new Error(
        data.message || data.error || `Request failed with status ${response.status}`
      );
      err.status = response.status;
      err.details = data;
      throw err;
    }

    this.telemetry.readerReachable = true;
    return data;
  }

  async getSites() {
    try {
      const data = await this.fetchJson('/api/v1/sites');
      const sites = Array.isArray(data?.sites) && data.sites.length > 0
        ? data.sites
        : DEFAULT_SITES_FALLBACK.sites.map((s) => ({ ...s }));
      const defaultSiteId =
        typeof data?.defaultSiteId === 'string' && data.defaultSiteId.trim()
          ? data.defaultSiteId.trim()
          : sites[0]?.id || DEFAULT_SITES_FALLBACK.defaultSiteId;

      this.telemetry.sites = sites.map((s) => ({ ...s }));
      if (!this.telemetry.activeSiteId) {
        this.telemetry.activeSiteId = defaultSiteId;
      }

      return { defaultSiteId, sites };
    } catch {
      return {
        defaultSiteId: DEFAULT_SITES_FALLBACK.defaultSiteId,
        sites: DEFAULT_SITES_FALLBACK.sites.map((s) => ({ ...s })),
      };
    }
  }

  async getStatus(refresh = false, site = undefined) {
    const qs = buildQueryString({
      refresh: refresh ? 'true' : undefined,
      site,
    });
    const status = await this.fetchJson(`/api/v1/parking/status${qs}`);
    this.updateTelemetryFromPayload(status, site);
    return status;
  }

  async getStats(refresh = false, site = undefined) {
    const qs = buildQueryString({
      refresh: refresh ? 'true' : undefined,
      site,
    });
    try {
      const stats = await this.fetchJson(`/api/v1/parking/stats${qs}`);
      this.updateTelemetryFromPayload(stats, site);
      return stats;
    } catch (err) {
      // Backwards-compatible fallback when talking to a legacy reader without /api/v1/parking/stats
      if (err && (err.status === 404 || err.status === 501)) {
        const status = await this.getStatus(refresh, site);
        const fallbackStats = {
          totalSlots: status.totalSlots ?? status.totalSpots ?? 0,
          occupiedSlots: status.occupiedSlots ?? status.occupiedByEmployees ?? 0,
          reservedSlots: status.reservedSlots ?? status.reservedForVisitorsToday ?? 0,
          availableSlots: status.availableSlots ?? status.availableSpots ?? 0,
          isFull: Boolean(status.isFull),
          totalPasses: status.totalPasses ?? 0,
          accessesToday: status.accessesToday ?? 0,
          incidentsToday: status.incidentsToday ?? 0,
          tenant: status.tenant ?? this.telemetry.tenant ?? 'rewe',
          portalAccount: status.portalAccount ?? this.telemetry.portalAccount ?? null,
          mode: status.mode ?? this.telemetry.mode ?? 'mock',
          allowLiveWrites: Boolean(status.allowLiveWrites),
          extractionMethod:
            status.extractionMethod ?? this.telemetry.extractionMethod ?? 'mock',
          lastUpdated:
            status.lastUpdated || status.lastSyncedAt || new Date().toISOString(),
          legacyFallback: true,
        };
        this.updateTelemetryFromPayload(fallbackStats, site);
        return fallbackStats;
      }
      throw err;
    }
  }

  async refresh(site = undefined) {
    const qs = buildQueryString({ site });
    const status = await this.fetchJson(`/api/v1/parking/refresh${qs}`, {
      method: 'POST',
    });
    this.updateTelemetryFromPayload(status, site);
    return status;
  }

  async getSlots(status, refresh = false, site = undefined) {
    const qs = buildQueryString({
      status,
      refresh: refresh ? 'true' : undefined,
      site,
    });
    return this.fetchJson(`/api/v1/parking/slots${qs}`);
  }

  async getPasses(q = '', refresh = false, site = undefined) {
    const qs = buildQueryString({
      q,
      refresh: refresh ? 'true' : undefined,
      site,
    });
    return this.fetchJson(`/api/v1/parking/passes${qs}`);
  }

  async getDetailedReservations(tab = 'all', q = '', refresh = false, site = undefined) {
    const qs = buildQueryString({
      tab,
      q,
      refresh: refresh ? 'true' : undefined,
      site,
    });
    return this.fetchJson(`/api/v1/parking/reservations${qs}`);
  }

  async createReservation(payload, site = undefined) {
    const qs = buildQueryString({ site });
    return this.fetchJson(`/api/v1/parking/reservations${qs}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getReservation(id, site = undefined) {
    const qs = buildQueryString({ site });
    return this.fetchJson(`/api/v1/parking/reservations/${encodeURIComponent(id)}${qs}`);
  }

  async cancelReservation(id, site = undefined) {
    const qs = buildQueryString({ site });
    return this.fetchJson(`/api/v1/parking/reservations/${encodeURIComponent(id)}${qs}`, {
      method: 'DELETE',
    });
  }
}

const instance = new ParkingReaderClient();
instance.ParkingReaderClient = ParkingReaderClient;
module.exports = instance;
