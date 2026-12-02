/**
 * Hardened HTTP client for communicating with parking-agentic-reader-service
 * (supports internal X-API-Key + Cloud Run OIDC service-to-service IAM tokens).
 */
class ParkingReaderClient {
  constructor(baseUrl = process.env.PARKING_READER_URL || 'http://localhost:4001') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.cachedOidcToken = null;
    this.cachedOidcExpiresAt = 0;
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

    const response = await fetch(url, {
      ...options,
      headers,
    });

    const data = await response.json();
    if (!response.ok) {
      const err = new Error(
        data.message || data.error || `Request failed with status ${response.status}`
      );
      err.status = response.status;
      err.details = data;
      throw err;
    }
    return data;
  }

  async getStatus(refresh = false) {
    const qs = refresh ? '?refresh=true' : '';
    return this.fetchJson(`/api/v1/parking/status${qs}`);
  }

  async getStats(refresh = false) {
    const qs = refresh ? '?refresh=true' : '';
    return this.fetchJson(`/api/v1/parking/stats${qs}`);
  }

  async refresh() {
    return this.fetchJson('/api/v1/parking/refresh', { method: 'POST' });
  }

  async getSlots(status, refresh = false) {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (refresh) params.set('refresh', 'true');
    const qs = params.toString();
    return this.fetchJson(`/api/v1/parking/slots${qs ? `?${qs}` : ''}`);
  }

  async getPasses(q = '', refresh = false) {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (refresh) params.set('refresh', 'true');
    const qs = params.toString();
    return this.fetchJson(`/api/v1/parking/passes${qs ? `?${qs}` : ''}`);
  }

  async getDetailedReservations(tab = 'all', q = '', refresh = false) {
    const params = new URLSearchParams();
    if (tab) params.set('tab', tab);
    if (q) params.set('q', q);
    if (refresh) params.set('refresh', 'true');
    const qs = params.toString();
    return this.fetchJson(`/api/v1/parking/reservations${qs ? `?${qs}` : ''}`);
  }

  async createReservation(payload) {
    return this.fetchJson('/api/v1/parking/reservations', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async getReservation(id) {
    return this.fetchJson(`/api/v1/parking/reservations/${encodeURIComponent(id)}`);
  }

  async cancelReservation(id) {
    return this.fetchJson(`/api/v1/parking/reservations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
}

module.exports = new ParkingReaderClient();
