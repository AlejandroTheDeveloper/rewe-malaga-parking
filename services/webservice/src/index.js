require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { initializeApp, getApps } = require('firebase-admin/app');
const parkingReader = require('./parkingReaderClient');
const { AuthService } = require('./authService');
const notificationService = require('./notificationService');
const store = require('./store');

const app = express();
const PORT = process.env.PORT || 3000;
const CLIENT_DIST = path.join(__dirname, '../client/dist');

// Firebase Web Config (injected via environment variables on Cloud Run or .env locally)
const firebaseProjectId = process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || '';
const firebaseApiKey = process.env.FIREBASE_API_KEY || '';
const firebaseAppId = process.env.FIREBASE_APP_ID || '';
const firebaseAuthEnabled = Boolean(firebaseProjectId && firebaseApiKey && firebaseAppId);

if (firebaseAuthEnabled && getApps().length === 0) {
  initializeApp({ projectId: firebaseProjectId });
}

const authService = new AuthService(firebaseAuthEnabled);

const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.set('trust proxy', 1);
app.use(
  helmet({
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    contentSecurityPolicy: false,
  })
);
app.use(
  cors({
    origin(origin, cb) {
      if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
        return cb(null, true);
      }
      return cb(new Error('Not allowed by CORS'));
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '256kb' }));

const authLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Try again shortly.', code: 'RATE_LIMITED' },
});

const publicLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down.', code: 'RATE_LIMITED' },
});

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/switch-profile', authLimiter);
app.use('/api/public', publicLimiter);

// Request logging
app.use((req, res, next) => {
  console.log(`[WebService] ${req.method} ${req.url}`);
  next();
});

// Resolve authenticated user on every request
app.use(async (req, res, next) => {
  try {
    req.authUser = await authService.resolveUserFromRequest(req);
  } catch {
    req.authUser = null;
  }
  next();
});

// Public health & auth config endpoints
app.get('/api/health', (req, res) => {
  res.json({
    service: 'Rewe Digital Malaga - Parking WebService',
    status: 'ok',
    firebaseAuthEnabled,
    mode: process.env.PARKING_MODE || 'mock',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/auth/config', (req, res) => {
  if (!firebaseAuthEnabled) {
    return res.json({ enabled: false, demoSwitchEnabled: authService.demoSwitchEnabled });
  }
  res.json({
    enabled: true,
    demoSwitchEnabled: authService.demoSwitchEnabled,
    firebaseConfig: {
      apiKey: firebaseApiKey,
      authDomain: process.env.FIREBASE_AUTH_DOMAIN || `${firebaseProjectId}.firebaseapp.com`,
      projectId: firebaseProjectId,
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET || `${firebaseProjectId}.firebasestorage.app`,
      messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
      appId: firebaseAppId,
    },
  });
});

app.get('/api/auth/me', (req, res) => {
  res.json({
    authenticated: Boolean(req.authUser),
    user: req.authUser || null,
    demoSwitchEnabled: authService.demoSwitchEnabled,
    firebaseAuthEnabled,
  });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'email and password are required', code: 'INVALID_INPUT' });
  }
  const user = authService.authenticateCredentials(email, password);
  if (!user) {
    return res.status(401).json({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
  }
  authService.setSessionCookie(req, res, user);
  res.json({ user });
});

app.post('/api/auth/logout', (req, res) => {
  authService.clearCookies(res);
  res.json({ ok: true });
});

app.post('/api/auth/switch-profile', (req, res) => {
  if (!authService.demoSwitchEnabled) {
    return res.status(403).json({
      error: 'Demo profile switching is disabled',
      code: 'DEMO_SWITCH_DISABLED',
    });
  }
  const { role } = req.body || {};
  if (role !== 'admin' && role !== 'user') {
    return res.status(400).json({ error: "role must be 'admin' or 'user'", code: 'INVALID_ROLE' });
  }

  if (req.authUser && (req.headers.authorization || '').startsWith('Bearer ')) {
    const updatedUser = { ...req.authUser, role };
    authService.setRoleOverrideCookie(req, res, role);
    return res.json({ user: updatedUser });
  }

  const demoUser = authService.getDemoUser(role);
  authService.setSessionCookie(req, res, demoUser);
  res.json({ user: demoUser });
});

function requireAuth(req, res, next) {
  if (!req.authUser) {
    return res.status(401).json({
      error: 'Authentication required. Please sign in.',
      code: 'UNAUTHORIZED',
    });
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (!req.authUser) {
    return res.status(401).json({
      error: 'Authentication required. Please sign in.',
      code: 'UNAUTHORIZED',
    });
  }
  if (req.authUser.role !== 'admin') {
    return res.status(403).json({
      error: 'Admin privileges required for this operation.',
      code: 'FORBIDDEN',
    });
  }
  return next();
}

// Serve compiled PWA frontend assets
app.use(express.static(CLIENT_DIST));
app.use(express.static(path.join(__dirname, '../client/public')));

let mockTotalSpotsOverride = null;
let mockOccupiedDelta = 0;

const mockPasses = [
  {
    id: 'pass-emp-01',
    nombre: 'Alejandro (Tech Lead)',
    tipoDePase: 'Aparcamiento REWE PTA',
    estadoPresencia: 'Presente',
    ultimoMovimiento: new Date(Date.now() - 3600000 * 2).toISOString(),
    inicioValidez: '2026-01-01',
    finValidez: '2026-12-31',
    numeroPlaza: 'PA-01',
    matriculas: ['1234-BBB'],
  },
  {
    id: 'pass-emp-02',
    nombre: 'Carlos (Product Owner)',
    tipoDePase: 'Aparcamiento REWE PTA',
    estadoPresencia: 'Presente',
    ultimoMovimiento: new Date(Date.now() - 3600000 * 3).toISOString(),
    inicioValidez: '2026-01-01',
    finValidez: '2026-12-31',
    numeroPlaza: 'PA-02',
    matriculas: ['5678-CCC'],
  },
  {
    id: 'pass-emp-03',
    nombre: 'Maria (DevOps)',
    tipoDePase: 'Aparcamiento REWE PTA',
    estadoPresencia: 'Indefinido',
    ultimoMovimiento: null,
    inicioValidez: '2026-01-01',
    finValidez: '2026-12-31',
    numeroPlaza: 'PA-03',
    matriculas: ['9012-DDD'],
  },
  {
    id: 'pass-emp-04',
    nombre: 'Youssef Ayad',
    tipoDePase: 'Aparcamiento REWE PTA',
    estadoPresencia: 'En paso',
    ultimoMovimiento: new Date(Date.now() - 60000 * 25).toISOString(),
    inicioValidez: '2026-01-01',
    finValidez: '2026-12-31',
    numeroPlaza: 'PA-04',
    matriculas: ['7721-JKL'],
  },
];

async function formatParkingStatus(readerStatus, readerStats) {
  const localResList = await store.listReservations();
  const baseTotal = readerStatus?.totalSlots || Number(process.env.TOTAL_SPOTS) || 20;
  const totalSpots = mockTotalSpotsOverride !== null ? mockTotalSpotsOverride : baseTotal;
  const baseOccupied =
    readerStatus?.occupiedSlots !== undefined
      ? readerStatus.occupiedSlots
      : mockPasses.filter((p) => p.estadoPresencia === 'Presente').length;

  const occupiedByEmployees = Math.min(totalSpots, Math.max(0, baseOccupied + mockOccupiedDelta));
  const reservedForVisitorsToday = Math.max(
    0,
    readerStatus ? (readerStatus.reservedSlots ?? 0) : localResList.length
  );
  const availableSpots = Math.max(0, totalSpots - occupiedByEmployees - reservedForVisitorsToday);
  const occupancyPercent =
    totalSpots > 0 ? Math.min(100, Math.round(((totalSpots - availableSpots) / totalSpots) * 100)) : 0;

  const isReaderMode = Boolean(readerStatus) && process.env.PARKING_MODE === 'reader';
  return {
    totalSpots,
    occupiedByEmployees,
    reservedForVisitorsToday,
    availableSpots,
    isFull: availableSpots <= 0 && totalSpots > 0,
    occupancyPercent,
    lastSyncedAt: readerStatus?.lastUpdated || new Date().toISOString(),
    mode: isReaderMode ? 'reader' : 'mock',
    portalAccount: readerStatus?.portalAccount || 'malaga.office@rewe-digital.es',
    tenant: readerStatus?.tenant || 'REWE digital Spain · Málaga TechPark PTA',
    totalPasses: readerStats?.totalPasses,
    accessesToday: readerStats?.accessesToday,
    incidentsToday: readerStats?.incidentsToday,
    allowLiveWrites: readerStatus?.allowLiveWrites ?? false,
  };
}

function sanitizeStatusForUser(status, role) {
  if (role === 'user') {
    const { portalAccount, accessesToday, incidentsToday, totalPasses, ...safe } = status;
    return safe;
  }
  return status;
}

async function fetchCurrentStatus(refresh = false) {
  try {
    const [readerStatus, readerStats] = await Promise.all([
      refresh ? parkingReader.refresh() : parkingReader.getStatus(false),
      parkingReader.getStats(refresh).catch(() => null),
    ]);
    return await formatParkingStatus(readerStatus, readerStats);
  } catch {
    return await formatParkingStatus(null, null);
  }
}

// -------------------------------------------------------------
// Authenticated Status & Sync (Admin + Normal User; PII stripped for User)
// -------------------------------------------------------------

app.get('/api/status', requireAuth, async (req, res) => {
  const status = await fetchCurrentStatus(false);
  await notificationService.evaluateOccupancy(status);
  res.json(sanitizeStatusForUser(status, req.authUser.role));
});

app.post('/api/status/sync', requireAuth, async (req, res) => {
  const status = await fetchCurrentStatus(true);
  await notificationService.evaluateOccupancy(status);
  res.json(sanitizeStatusForUser(status, req.authUser.role));
});

// -------------------------------------------------------------
// Admin-Only Mock Simulator & Passes
// -------------------------------------------------------------

app.patch('/api/mock/config', requireAdmin, async (req, res) => {
  const { totalSpots } = req.body || {};
  if (typeof totalSpots !== 'number' || !Number.isFinite(totalSpots) || totalSpots < 1 || totalSpots > 200) {
    return res.status(400).json({ error: 'totalSpots must be a number between 1 and 200' });
  }
  mockTotalSpotsOverride = Math.round(totalSpots);
  const status = await fetchCurrentStatus(false);
  await notificationService.evaluateOccupancy(status);
  res.json(status);
});

app.get('/api/passes', requireAdmin, async (req, res) => {
  const q = String(req.query.q || '').trim();
  const refresh = req.query.refresh === 'true';

  try {
    const data = await parkingReader.getPasses(q, refresh);
    if (Array.isArray(data?.passes)) {
      return res.json({ passes: data.passes });
    }
  } catch {
    // Fallback to local mock passes if reader does not expose /passes
  }

  const lower = q.toLowerCase();
  const filtered = mockPasses.filter(
    (p) =>
      p.nombre.toLowerCase().includes(lower) ||
      p.matriculas.some((m) => m.toLowerCase().includes(lower))
  );
  res.json({ passes: filtered });
});

app.post('/api/passes/:id/toggle-presence', requireAdmin, async (req, res) => {
  const pass = mockPasses.find((p) => p.id === req.params.id);
  if (!pass) return res.status(404).json({ error: 'Pass not found' });

  const wasPresent = pass.estadoPresencia === 'Presente';
  pass.estadoPresencia = wasPresent ? 'Indefinido' : 'Presente';
  pass.ultimoMovimiento = pass.estadoPresencia === 'Presente' ? new Date().toISOString() : null;
  mockOccupiedDelta += wasPresent ? -1 : 1;

  const status = await fetchCurrentStatus(false);
  await notificationService.evaluateOccupancy(status);
  res.json({ pass, status });
});

// -------------------------------------------------------------
// Admin-Only Reservations
// -------------------------------------------------------------

app.get('/api/reservations', requireAdmin, async (req, res) => {
  const tab = String(req.query.tab || 'today');
  const q = String(req.query.q || '').trim();
  const refresh = req.query.refresh === 'true';

  try {
    const readerData = await parkingReader.getDetailedReservations(tab, q, refresh);
    if (Array.isArray(readerData?.reservations)) {
      return res.json({ reservations: readerData.reservations });
    }
  } catch {
    // Fallback to local/slot-based reservations
  }

  const localList = await store.listReservations();
  const merged = new Map(localList.map((r) => [r.id, r]));

  try {
    const slots = await parkingReader.getSlots(undefined, refresh);
    const reservedSlots = slots.filter((s) => s.status === 'reserved');
    reservedSlots.forEach((s, idx) => {
      const id = `reader-slot-${s.id || idx + 1}`;
      if (!merged.has(id)) {
        merged.set(id, {
          id,
          localizador: `REW-${1000 + idx}`,
          titular: `Visitante ${idx + 1}`,
          fechaInicio: new Date().toISOString().split('T')[0] + 'T08:00:00Z',
          fechaFin: new Date().toISOString().split('T')[0] + 'T19:00:00Z',
          plazaAsignada: s.code,
          matriculas: ['2244-XYZ'],
          fechaUso: null,
          status: 'active',
        });
      }
    });
  } catch {
    // Ignore when reader unavailable
  }

  let list = Array.from(merged.values());
  if (tab === 'today') list = list.filter((r) => r.status === 'active');
  else if (tab === 'upcoming') list = list.filter((r) => r.status === 'upcoming');
  else if (tab === 'expired') list = list.filter((r) => r.status === 'expired');

  if (q) {
    const lower = q.toLowerCase();
    list = list.filter(
      (r) =>
        r.localizador.toLowerCase().includes(lower) ||
        r.titular.toLowerCase().includes(lower) ||
        r.plazaAsignada.toLowerCase().includes(lower) ||
        r.matriculas.some((m) => m.toLowerCase().includes(lower))
    );
  }

  res.json({ reservations: list });
});

app.post('/api/reservations', requireAdmin, async (req, res) => {
  try {
    const { titular, matriculas, fechaInicio, fechaFin, observaciones, plazaAsignada } = req.body || {};
    const plates = Array.isArray(matriculas) ? matriculas : matriculas ? [matriculas] : [];

    let created;
    try {
      const reservation = await parkingReader.createReservation({
        guestName: titular,
        guestEmail: `${String(titular || 'guest').toLowerCase().replace(/\s+/g, '.')}@guest.com`,
        licensePlate: plates[0] || 'N/A',
        startTime: fechaInicio || new Date().toISOString(),
        endTime: fechaFin || new Date(Date.now() + 86400000).toISOString(),
        notes: observaciones,
      });
      created = {
        id: reservation.id,
        localizador: reservation.localizador || `REW-${reservation.id.slice(-4).toUpperCase()}`,
        titular: reservation.guestName,
        fechaInicio: reservation.startTime,
        fechaFin: reservation.endTime,
        plazaAsignada: plazaAsignada || reservation.slotCode,
        matriculas: plates.length > 0 ? plates : [reservation.licensePlate],
        fechaUso: null,
        observaciones,
        status: 'active',
      };
    } catch (err) {
      if (err.status === 409) throw err;
      const id = `res-${Date.now().toString(36)}`;
      created = {
        id,
        localizador: `REW-${id.slice(-4).toUpperCase()}`,
        titular,
        fechaInicio: fechaInicio || new Date().toISOString(),
        fechaFin: fechaFin || new Date(Date.now() + 86400000).toISOString(),
        plazaAsignada: plazaAsignada || 'PB-AUTO',
        matriculas: plates,
        fechaUso: null,
        observaciones,
        status: 'active',
      };
      await store.saveReservation(created);
    }

    const status = await fetchCurrentStatus(false);
    await notificationService.evaluateOccupancy(status);
    res.status(201).json({ reservation: created, status });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

app.delete('/api/reservations/:id', requireAdmin, async (req, res) => {
  const { id } = req.params;
  await store.deleteReservation(id);
  try {
    await parkingReader.cancelReservation(id);
  } catch {
    // Ignore if local-only
  }
  const status = await fetchCurrentStatus(false);
  await notificationService.evaluateOccupancy(status);
  res.json({ ok: true, status });
});

// -------------------------------------------------------------
// Admin-Only Visitor Shareable Invite Links
// -------------------------------------------------------------

app.get('/api/invites', requireAdmin, async (req, res) => {
  const invites = await store.listInvites();
  res.json({ invites });
});

app.post('/api/invites', requireAdmin, async (req, res) => {
  const { hostName, visitorName, startDate, durationDays, validDays, notes } = req.body || {};
  const token = Math.random().toString(36).substring(2, 10) + Date.now().toString(36);
  const days = Math.min(Math.max(Number(durationDays || validDays) || 1, 1), 30);

  const start = startDate ? new Date(startDate) : new Date();
  const startIso = start.toISOString().split('T')[0];
  const end = new Date(start);
  end.setDate(end.getDate() + days - 1);
  const endIso = end.toISOString().split('T')[0];

  const baseUrl = process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
  const inviteUrl = `${baseUrl}/visit/${token}`;

  const invite = {
    token,
    hostName: hostName || req.authUser?.name || 'REWE Employee',
    visitorName: visitorName || '',
    startDate: startIso,
    durationDays: days,
    endDate: endIso,
    notes: notes || '',
    status: 'pending',
    createdAt: new Date().toISOString(),
    inviteUrl,
    shareUrl: inviteUrl,
  };

  await store.saveInvite(invite);
  res.status(201).json({ invite });
});

app.delete('/api/invites/:token', requireAdmin, async (req, res) => {
  const invite = await store.getInvite(req.params.token);
  if (!invite) return res.status(404).json({ error: 'Invite not found' });
  invite.status = 'revoked';
  await store.saveInvite(invite);
  res.json({ ok: true });
});

// -------------------------------------------------------------
// Authenticated Notifications & Alerting (Admin + Normal User)
// -------------------------------------------------------------

app.get('/api/notifications/config', requireAuth, (req, res) => {
  res.json({ config: notificationService.getMaskedConfig() });
});

app.put('/api/notifications/config', requireAuth, (req, res) => {
  const payload =
    req.body && typeof req.body === 'object' && 'config' in req.body ? req.body.config : req.body;
  const updated = notificationService.updateConfig(payload || {});
  res.json({ config: updated });
});

app.post('/api/notifications/test', requireAuth, async (req, res) => {
  const { channel, simulateFull } = req.body || {};
  const validChannels = ['all', 'teams', 'email'];
  const normalizedChannel = validChannels.includes(channel) ? channel : 'all';
  const status = await fetchCurrentStatus(false);
  const results = await notificationService.sendTestAlert(
    { channel: normalizedChannel, simulateFull: Boolean(simulateFull) },
    status
  );
  res.json({ results });
});

app.get('/api/notifications/history', requireAuth, (req, res) => {
  res.json({ history: notificationService.getHistory() });
});

// -------------------------------------------------------------
// Public Visitor Self-Service Endpoints (no login required)
// -------------------------------------------------------------

app.get('/api/public/invites/:token', async (req, res) => {
  const invite = await store.getInvite(req.params.token);
  if (!invite) {
    return res.status(404).json({
      valid: false,
      reason: 'Link de invitación no válido o expirado',
    });
  }

  const status = await fetchCurrentStatus(false);
  res.json({
    valid: invite.status === 'pending',
    reason: invite.status !== 'pending' ? `Invite is ${invite.status}` : undefined,
    invite,
    reservation: invite.reservation || undefined,
    availability: {
      totalSpots: status.totalSpots,
      availableSpotsForWindow: status.availableSpots,
      canReserve: status.availableSpots > 0 && invite.status === 'pending',
    },
  });
});

app.post('/api/public/invites/:token/reserve', async (req, res) => {
  const invite = await store.getInvite(req.params.token);
  if (!invite || invite.status !== 'pending') {
    return res.status(400).json({ error: 'Invitación no válida o ya utilizada' });
  }

  const { visitorName, matriculas, email } = req.body || {};
  try {
    const startTime = new Date(`${invite.startDate}T08:00:00Z`).toISOString();
    const endTime = new Date(`${invite.endDate}T20:00:00Z`).toISOString();
    const plates = Array.isArray(matriculas) ? matriculas : [matriculas];

    let formattedReservation;
    try {
      const reservation = await parkingReader.createReservation({
        guestName: visitorName || invite.visitorName || 'Visitante',
        guestEmail: email || 'visitor@external.com',
        licensePlate: plates.join(', '),
        startTime,
        endTime,
        requestedBy: invite.hostName,
        notes: `Autoreserva mediante enlace de invitación (${invite.token})`,
      });
      formattedReservation = {
        id: reservation.id,
        localizador: reservation.localizador || `REW-${reservation.id.slice(-4).toUpperCase()}`,
        titular: reservation.guestName,
        fechaInicio: reservation.startTime,
        fechaFin: reservation.endTime,
        plazaAsignada: reservation.slotCode,
        matriculas: plates,
        fechaUso: null,
        status: 'active',
      };
    } catch (err) {
      if (err.status === 409) throw err;
      const id = `res-${Date.now().toString(36)}`;
      formattedReservation = {
        id,
        localizador: `REW-${id.slice(-4).toUpperCase()}`,
        titular: visitorName || invite.visitorName || 'Visitante',
        fechaInicio: startTime,
        fechaFin: endTime,
        plazaAsignada: 'PB-VIS',
        matriculas: plates,
        fechaUso: null,
        status: 'active',
      };
      await store.saveReservation(formattedReservation);
    }

    invite.status = 'redeemed';
    invite.redeemedAt = new Date().toISOString();
    invite.reservationId = formattedReservation.id;
    invite.localizador = formattedReservation.localizador;
    invite.reservation = formattedReservation;
    await store.saveInvite(invite);

    const status = await fetchCurrentStatus(false);
    await notificationService.evaluateOccupancy(status);

    res.status(201).json({
      reservation: formattedReservation,
      invite,
    });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

// API 404 handler
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found', code: 'NOT_FOUND' });
});

// PWA SPA Fallback (Serves React index.html for all page routes)
app.get('*', (req, res) => {
  res.sendFile(path.join(CLIENT_DIST, 'index.html'));
});

// Background occupancy monitor for proactive garage-full alerts
const pollIntervalMs =
  process.env.ALERT_POLL_INTERVAL_MS !== undefined ? Number(process.env.ALERT_POLL_INTERVAL_MS) : 60_000;
if (Number.isFinite(pollIntervalMs) && pollIntervalMs > 0) {
  const timer = setInterval(() => {
    fetchCurrentStatus(false)
      .then((status) => notificationService.evaluateOccupancy(status))
      .catch(() => {});
  }, pollIntervalMs);
  timer.unref();
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🌐 REWE Parking WebService & PWA running on http://0.0.0.0:${PORT}`);
  console.log(`🔗 ParkingReader backend at: ${process.env.PARKING_READER_URL || 'http://localhost:4001'}`);
  console.log(`🔐 Firebase Auth: ${firebaseAuthEnabled ? `enabled (${firebaseProjectId})` : 'demo/credential mode'}`);
});
