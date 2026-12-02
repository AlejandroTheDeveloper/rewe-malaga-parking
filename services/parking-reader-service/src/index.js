require('dotenv').config();
const express = require('express');
const cors = require('cors');
const provider = require('./thirdPartyProvider');

const app = express();
const PORT = process.env.PORT || 4001;

app.use(cors());
app.use(express.json());

// Request logging
app.use((req, res, next) => {
  console.log(`[ParkingReader] ${req.method} ${req.url}`);
  next();
});

// Health check
app.get('/api/v1/health', (req, res) => {
  res.json({
    service: 'ParkingReader API Service',
    status: 'ok',
    timestamp: new Date().toISOString()
  });
});

// 1. Get real-time parking status (occupied, available, full indicator)
app.get('/api/v1/parking/status', (req, res) => {
  try {
    const status = provider.getRealtimeStatus();
    res.json(status);
  } catch (error) {
    res.status(500).json({ error: 'Failed to retrieve parking status', message: error.message });
  }
});

// 2. List slots
app.get('/api/v1/parking/slots', (req, res) => {
  try {
    const { status } = req.query;
    const slots = provider.getSlots(status);
    res.json(slots);
  } catch (error) {
    res.status(500).json({ error: 'Failed to retrieve slots', message: error.message });
  }
});

// 3. Create guest / user reservation with 3rd party
app.post('/api/v1/parking/reservations', (req, res) => {
  try {
    const { guestName, guestEmail, licensePlate, startTime, endTime, requestedBy, notes } = req.body;

    if (!guestName || !guestEmail || !startTime || !endTime) {
      return res.status(400).json({
        error: 'Validation failed',
        message: 'guestName, guestEmail, startTime, and endTime are required'
      });
    }

    const reservation = provider.createReservation({
      guestName,
      guestEmail,
      licensePlate,
      startTime,
      endTime,
      requestedBy,
      notes
    });

    res.status(201).json(reservation);
  } catch (error) {
    if (error.message.includes('PARKING_FULL')) {
      return res.status(409).json({
        error: 'Parking full',
        message: 'No available parking slots at this moment'
      });
    }
    res.status(500).json({ error: 'Failed to create reservation', message: error.message });
  }
});

// 4. Get reservation by ID
app.get('/api/v1/parking/reservations/:id', (req, res) => {
  const reservation = provider.getReservation(req.params.id);
  if (!reservation) {
    return res.status(404).json({ error: 'Reservation not found' });
  }
  res.json(reservation);
});

// 5. Cancel reservation
app.delete('/api/v1/parking/reservations/:id', (req, res) => {
  const success = provider.cancelReservation(req.params.id);
  if (!success) {
    return res.status(404).json({ error: 'Reservation not found or already cancelled' });
  }
  res.json({ message: 'Reservation cancelled successfully' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 ParkingReader API Service running on http://0.0.0.0:${PORT}`);
});
