/**
 * Client for communicating with the ParkingReader API Service
 */
class ParkingReaderClient {
  constructor(baseUrl = process.env.PARKING_READER_URL || 'http://localhost:4001') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async fetchJson(endpoint, options = {}) {
    const url = `${this.baseUrl}${endpoint}`;
    const response = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });

    const data = await response.json();
    if (!response.ok) {
      const err = new Error(data.message || data.error || `Request failed with status ${response.status}`);
      err.status = response.status;
      err.details = data;
      throw err;
    }
    return data;
  }

  // Get real-time occupancy status
  async getStatus() {
    return this.fetchJson('/api/v1/parking/status');
  }

  // Get slots list
  async getSlots(status) {
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    return this.fetchJson(`/api/v1/parking/slots${query}`);
  }

  // Create guest or user reservation
  async createReservation(payload) {
    return this.fetchJson('/api/v1/parking/reservations', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  // Get reservation
  async getReservation(id) {
    return this.fetchJson(`/api/v1/parking/reservations/${id}`);
  }

  // Cancel reservation
  async cancelReservation(id) {
    return this.fetchJson(`/api/v1/parking/reservations/${id}`, {
      method: 'DELETE'
    });
  }
}

module.exports = new ParkingReaderClient();
