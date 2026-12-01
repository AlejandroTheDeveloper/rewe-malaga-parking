require('dotenv').config();
const express = require('express');
const cors = require('cors');
const parkingReader = require('./parkingReaderClient');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Log requests
app.use((req, res, next) => {
  console.log(`[WebService] ${req.method} ${req.url}`);
  next();
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    service: 'Rewe Digital Malaga - Parking WebService',
    status: 'ok',
    timestamp: new Date().toISOString()
  });
});

/**
 * FEATURE 1: View Parking Status & Notification Check
 * Returns parking slots remaining, occupied, and whether it is FULL.
 * The frontend/PWA uses this to trigger full notifications.
 */
app.get('/api/parking/overview', async (req, res) => {
  try {
    const status = await parkingReader.getStatus();
    
    // Custom business rules for Malaga office:
    const notificationThreshold = 3; // Trigger "Almost Full" alert when 3 or fewer slots
    const isAlmostFull = status.availableSlots > 0 && status.availableSlots <= notificationThreshold;

    res.json({
      location: 'Rewe Digital Spain - Malaga Office',
      ...status,
      alerts: {
        isFull: status.isFull,
        isAlmostFull,
        alertLevel: status.isFull ? 'CRITICAL' : (isAlmostFull ? 'WARNING' : 'NORMAL'),
        message: status.isFull
          ? 'Parking is currently full. No slots available.'
          : (isAlmostFull ? `Only ${status.availableSlots} slots remaining!` : 'Slots available.')
      }
    });
  } catch (error) {
    console.error('Error fetching parking status:', error.message);
    res.status(error.status || 502).json({
      error: 'ParkingReader service unavailable',
      details: error.message
    });
  }
});

/**
 * View individual parking slots
 */
app.get('/api/parking/slots', async (req, res) => {
  try {
    const slots = await parkingReader.getSlots(req.query.status);
    res.json({ count: slots.length, slots });
  } catch (error) {
    res.status(error.status || 502).json({
      error: 'Failed to retrieve parking slots',
      details: error.message
    });
  }
});

/**
 * FEATURE 2: Book a parking slot & Generate Shareable Guest Link
 * Sends a link for reserving a place / access pass for the guest
 */
app.post('/api/parking/reserve-guest', async (req, res) => {
  try {
    const { guestName, guestEmail, licensePlate, startTime, endTime, requestedBy, notes } = req.body;

    if (!guestName || !guestEmail || !startTime || !endTime) {
      return res.status(400).json({
        error: 'Missing required fields',
        required: ['guestName', 'guestEmail', 'startTime', 'endTime']
      });
    }

    // Call internal ParkingReader Service
    const reservation = await parkingReader.createReservation({
      guestName,
      guestEmail,
      licensePlate,
      startTime,
      endTime,
      requestedBy: requestedBy || 'rewe-employee',
      notes
    });

    // Generate user-friendly pass URL for the WebService / PWA
    const appBaseUrl = process.env.APP_BASE_URL || `http://localhost:${PORT}`;
    const guestPassUrl = `${appBaseUrl}/pass/${reservation.id}`;

    res.status(201).json({
      message: 'Guest parking reserved successfully',
      reservation: {
        ...reservation,
        shareableLink: guestPassUrl
      },
      shareInfo: {
        guestPassUrl,
        whatsappShareText: `Hola ${guestName}, tu plaza de parking en Rewe Digital Malaga está confirmada: ${guestPassUrl}`,
        emailSubject: `Parking Reservation - Rewe Digital Spain (Malaga)`
      }
    });
  } catch (error) {
    if (error.status === 409) {
      return res.status(409).json({
        error: 'Parking Full',
        message: 'No available slots left to fulfill this reservation request.'
      });
    }
    res.status(error.status || 502).json({
      error: 'Failed to complete reservation with ParkingReader',
      details: error.message
    });
  }
});

/**
 * Guest Pass Page Data (For PWA / Web UI to render guest digital ticket)
 */
app.get('/api/parking/pass/:id', async (req, res) => {
  try {
    const reservation = await parkingReader.getReservation(req.params.id);
    res.json({
      company: 'Rewe Digital Spain',
      location: 'Malaga Office',
      reservation
    });
  } catch (error) {
    res.status(error.status || 404).json({
      error: 'Guest pass not found or expired',
      details: error.message
    });
  }
});

app.listen(PORT, () => {
  console.log(`🌐 WebService API Gateway running on http://localhost:${PORT}`);
  console.log(`🔗 Connected to ParkingReader at: ${process.env.PARKING_READER_URL || 'http://localhost:4001'}`);
});
