/**
 * Adapter simulating the third-party parking system
 * (which teammates or you can later swap with real scraping/webhook/REST API)
 */
class ThirdPartyParkingProvider {
  constructor() {
    this.totalCapacity = 50;
    this.slots = [];
    this.reservations = new Map();

    // Initialize mock parking slots (Floors -1 and -2 in Malaga office)
    for (let i = 1; i <= this.totalCapacity; i++) {
      const floor = i <= 25 ? -1 : -2;
      const type = i <= 5 ? 'electric' : (i <= 7 ? 'disabled' : 'standard');
      const isOccupied = i <= 38; // 38 initially occupied out of 50
      this.slots.push({
        id: `slot-${String(i).padStart(3, '0')}`,
        code: `P${floor === -1 ? 'A' : 'B'}-${String(i).padStart(2, '0')}`,
        floor,
        type,
        status: isOccupied ? 'occupied' : 'available'
      });
    }
  }

  getRealtimeStatus() {
    const occupiedSlots = this.slots.filter(s => s.status === 'occupied').length;
    const reservedSlots = this.slots.filter(s => s.status === 'reserved').length;
    const availableSlots = this.totalCapacity - occupiedSlots - reservedSlots;

    return {
      totalSlots: this.totalCapacity,
      occupiedSlots,
      reservedSlots,
      availableSlots,
      isFull: availableSlots <= 0,
      lastUpdated: new Date().toISOString()
    };
  }

  getSlots(filterStatus) {
    if (!filterStatus) return [...this.slots];
    return this.slots.filter(s => s.status === filterStatus);
  }

  createReservation({ guestName, guestEmail, licensePlate, startTime, endTime, requestedBy, notes }) {
    // Find first available slot
    const slot = this.slots.find(s => s.status === 'available');
    if (!slot) {
      throw new Error('PARKING_FULL: No slots available for reservation');
    }

    const reservationId = `res-${Date.now().toString(36)}-${Math.floor(Math.random() * 1000)}`;
    slot.status = 'reserved';

    const reservation = {
      id: reservationId,
      guestName,
      guestEmail,
      licensePlate: licensePlate || 'N/A',
      slotCode: slot.code,
      slotId: slot.id,
      floor: slot.floor,
      startTime,
      endTime,
      requestedBy: requestedBy || 'rewe-user',
      notes: notes || '',
      status: 'confirmed',
      shareableLink: `http://localhost:3000/pass/${reservationId}`,
      createdAt: new Date().toISOString()
    };

    this.reservations.set(reservationId, reservation);
    return reservation;
  }

  getReservation(id) {
    return this.reservations.get(id) || null;
  }

  cancelReservation(id) {
    const reservation = this.reservations.get(id);
    if (!reservation) return false;

    // Release slot
    const slot = this.slots.find(s => s.id === reservation.slotId);
    if (slot) {
      slot.status = 'available';
    }

    reservation.status = 'cancelled';
    reservation.updatedAt = new Date().toISOString();
    return true;
  }
}

module.exports = new ThirdPartyParkingProvider();
