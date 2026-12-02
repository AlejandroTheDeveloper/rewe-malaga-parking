require('dotenv').config();
const crypto = require('node:crypto');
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
const { AUDIT_EVENTS, auditService, createAuditRouter } = require('./auditService');
const {
  buildConflictHttpError,
  executeStrictReservation,
  isStrictConflictError,
} = require('./reservationErrorHelper');
const { createMcpRouter } = require('./mcpServer');
const { createReclamationRouter } = require('./reclamationService');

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

// Public health, readiness & auth config endpoints
app.get('/api/health', (req, res) => {
  res.json({
    service: 'Rewe Digital Malaga - Parking WebService',
    status: 'ok',
    firebaseAuthEnabled,
    mode: process.env.PARKING_MODE || 'mock',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/ready', async (req, res) => {
  const siteId = typeof req.query.site === 'string' && req.query.site.trim() ? req.query.site.trim() : undefined;
  let readerHealthy = false;
  let readerError = null;
  try {
    await parkingReader.getStats(false, siteId);
    readerHealthy = true;
  } catch (err) {
    readerError = err instanceof Error ? err.message : 'Reader unreachable';
  }
  const telemetry = typeof parkingReader.getTelemetry === 'function' ? parkingReader.getTelemetry() : {};
  const mode = telemetry.mode || process.env.PARKING_MODE || 'mock';
  const firestoreEnabled = Boolean(
    process.env.FIRESTORE_ENABLED === 'true' ||
      (typeof store.getDb === 'function' && Boolean(store.getDb()))
  );
  res.status(200).json({
    status: readerHealthy || mode === 'mock' ? 'ok' : 'degraded',
    readerHealthy,
    mode,
    extractionMethod: telemetry.extractionMethod || (readerHealthy ? 'equinsa-api' : 'mock'),
    allowLiveWrites: Boolean(telemetry.allowLiveWrites),
    activeSiteId: telemetry.activeSiteId || siteId || 'malaga-equinsa',
    firestoreEnabled,
    uptimeSec: Math.round(process.uptime()),
    ...(readerError && !readerHealthy ? { readerError } : {}),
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
    auditService.log(
      AUDIT_EVENTS.ROLE_SWITCHED,
      { email: updatedUser.email, targetRole: role, via: 'bearer-override' },
      { actor: updatedUser.email, role, route: '/api/auth/switch-profile' }
    );
    return res.json({ user: updatedUser });
  }

  const demoUser = authService.getDemoUser(role);
  authService.setSessionCookie(req, res, demoUser);
  auditService.log(
    AUDIT_EVENTS.ROLE_SWITCHED,
    { email: demoUser.email, targetRole: role, via: 'demo-preview' },
    { actor: demoUser.email, role, route: '/api/auth/switch-profile' }
  );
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

if (typeof notificationService.setOnAlertDispatched === 'function') {
  notificationService.setOnAlertDispatched(({ event, results, status, timestamp }) => {
    auditService.log(
      AUDIT_EVENTS.TEAMS_ALERT_DISPATCHED,
      {
        event,
        availableSpots: status?.availableSpots,
        totalSpots: status?.totalSpots,
        channels: (results || []).map((r) => ({ channel: r.channel, status: r.status })),
        timestamp,
      },
      { actor: 'notification-service', role: 'system', route: '/api/notifications' }
    );
  });
}

let mockTotalSpotsOverride = null;
let mockOccupiedDelta = 0;
let reclaimedBonusSpots = 0;
const reclaimedPassIds = new Set();

function normalizeVehicleType(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'ev' || v === 'electric') return 'electric';
  if (v === 'pmr' || v === 'disabled') return 'disabled';
  return 'standard';
}

function buildFallbackSlots(totalSpots, occupiedByEmployees, reservedForVisitorsToday) {
  const count = Math.max(1, Number(totalSpots) || 20);
  const occupiedCount = Math.min(count, Math.max(0, Number(occupiedByEmployees) || 0));
  const reservedCount = Math.min(count - occupiedCount, Math.max(0, Number(reservedForVisitorsToday) || 0));
  const slots = [];
  for (let i = 1; i <= count; i++) {
    const code = `PTA-${String(i).padStart(2, '0')}`;
    const type = i <= 2 ? 'electric' : i === 3 ? 'disabled' : 'standard';
    let slotStatus = 'available';
    if (i > 3 && i <= 3 + occupiedCount) slotStatus = 'occupied';
    else if (i > 3 + occupiedCount && i <= 3 + occupiedCount + reservedCount) slotStatus = 'reserved';
    else if (occupiedCount + reservedCount >= count) slotStatus = i <= occupiedCount ? 'occupied' : 'reserved';
    slots.push({ id: `malaga-equinsa:${code}`, code, floor: -1, type, status: slotStatus });
  }
  return slots;
}

function computeSlotCountsSummary(slots, effectiveAvailableSpots, totalSpots) {
  const safeSlots = Array.isArray(slots) ? slots : [];
  const evSlots = safeSlots.filter((s) => s.type === 'electric');
  const pmrSlots = safeSlots.filter((s) => s.type === 'disabled');
  const stdSlots = safeSlots.filter((s) => (s.type || 'standard') === 'standard');
  const rawEvAvail = evSlots.filter((s) => s.status === 'available').length;
  const rawPmrAvail = pmrSlots.filter((s) => s.status === 'available').length;
  const rawStdAvail = stdSlots.filter((s) => s.status === 'available').length;
  const isFullOverride = effectiveAvailableSpots <= 0;

  const evAvailable = isFullOverride ? 0 : Math.min(effectiveAvailableSpots, rawEvAvail);
  const disabledAvailable = isFullOverride ? 0 : Math.min(effectiveAvailableSpots, rawPmrAvail);
  const standardAvailable = isFullOverride ? 0 : Math.min(effectiveAvailableSpots, rawStdAvail);

  return {
    evTotal: evSlots.length || (totalSpots >= 2 ? 2 : totalSpots),
    evAvailable,
    disabledTotal: pmrSlots.length || (totalSpots >= 3 ? 1 : 0),
    disabledAvailable,
    slotCounts: {
      total: totalSpots,
      available: {
        total: effectiveAvailableSpots,
        standard: standardAvailable,
        electric: evAvailable,
        disabled: disabledAvailable,
      },
      evAvailable,
      evTotal: evSlots.length || (totalSpots >= 2 ? 2 : totalSpots),
      disabledAvailable,
      disabledTotal: pmrSlots.length || (totalSpots >= 3 ? 1 : 0),
    },
  };
}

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

async function formatParkingStatus(readerStatus, readerStats, readerSlots, sitesInfo, activeSiteId) {
  const localResList = await store.listReservations();
  const baseTotal = readerStats?.totalSlots || readerStatus?.totalSlots || Number(process.env.TOTAL_SPOTS) || 20;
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
  const rawAvailable = Math.max(0, totalSpots - occupiedByEmployees - reservedForVisitorsToday);
  const availableSpots = Math.min(totalSpots, rawAvailable + reclaimedBonusSpots);
  const occupancyPercent =
    totalSpots > 0 ? Math.min(100, Math.round(((totalSpots - availableSpots) / totalSpots) * 100)) : 0;

  const telemetry = typeof parkingReader.getTelemetry === 'function' ? parkingReader.getTelemetry() : {};
  const resolvedSlots = Array.isArray(readerSlots) && readerSlots.length > 0
    ? readerSlots
    : buildFallbackSlots(totalSpots, occupiedByEmployees, reservedForVisitorsToday);
  const counts = computeSlotCountsSummary(resolvedSlots, availableSpots, totalSpots);

  const isReaderMode = Boolean(readerStatus) && process.env.PARKING_MODE === 'reader';
  const resolvedSiteId = activeSiteId || telemetry.activeSiteId || sitesInfo?.defaultSiteId || 'malaga-equinsa';
  const siteList = Array.isArray(sitesInfo?.sites) ? sitesInfo.sites : telemetry.sites || [];
  const activeSite = siteList.find((s) => s.id === resolvedSiteId);

  return {
    totalSpots,
    occupiedByEmployees,
    reservedForVisitorsToday,
    availableSpots,
    isFull: availableSpots <= 0 && totalSpots > 0,
    occupancyPercent,
    lastSyncedAt: readerStatus?.lastUpdated || readerStats?.lastUpdated || new Date().toISOString(),
    mode: readerStats?.mode || telemetry.mode || (isReaderMode ? 'reader' : 'mock'),
    extractionMethod: readerStats?.extractionMethod || telemetry.extractionMethod || (isReaderMode ? 'equinsa-api' : 'mock'),
    portalAccount: readerStats?.portalAccount || readerStatus?.portalAccount || 'malaga.office@rewe-digital.es',
    tenant: readerStats?.tenant || readerStatus?.tenant || 'REWE digital Spain · Málaga TechPark PTA',
    activeSiteId: resolvedSiteId,
    siteName: activeSite?.name || 'REWE Málaga TechPark PTA (Equinsa Parking)',
    sites: siteList,
    totalPasses: readerStats?.totalPasses,
    accessesToday: readerStats?.accessesToday,
    incidentsToday: readerStats?.incidentsToday,
    allowLiveWrites: readerStats?.allowLiveWrites ?? readerStatus?.allowLiveWrites ?? false,
    ...counts,
  };
}

function sanitizeStatusForUser(status, role) {
  if (role === 'user') {
    const { portalAccount, accessesToday, incidentsToday, totalPasses, ...safe } = status;
    return safe;
  }
  return status;
}

async function fetchCurrentStatus(refresh = false, siteId) {
  const targetSite = siteId && String(siteId).trim() ? String(siteId).trim() : undefined;
  try {
    const [readerStatus, readerStats, readerSlots, sitesInfo] = await Promise.all([
      refresh ? parkingReader.refresh(targetSite) : parkingReader.getStatus(false, targetSite),
      parkingReader.getStats(refresh, targetSite).catch(() => null),
      parkingReader.getSlots(undefined, refresh, targetSite).catch(() => null),
      parkingReader.getSites().catch(() => null),
    ]);
    return await formatParkingStatus(readerStatus, readerStats, readerSlots, sitesInfo, targetSite);
  } catch {
    return await formatParkingStatus(null, null, null, null, targetSite);
  }
}

async function fetchSlotsWithSimulatorAwareness(opts = {}) {
  const status = await fetchCurrentStatus(Boolean(opts.refresh), opts.site);
  let slots = null;
  try {
    const readerSlots = await parkingReader.getSlots(opts.status, Boolean(opts.refresh), opts.site);
    if (Array.isArray(readerSlots)) slots = readerSlots;
  } catch {
    // Fallback to synthesized slots below
  }
  if (!slots) {
    slots = buildFallbackSlots(status.totalSpots, status.occupiedByEmployees, status.reservedForVisitorsToday);
  }
  if (status.availableSpots <= 0) {
    slots = slots.map((s) => (s.status === 'available' ? { ...s, status: 'occupied' } : s));
  }
  if (opts.status) {
    return slots.filter((s) => s.status === opts.status);
  }
  return slots;
}

// -------------------------------------------------------------
// Authenticated Status & Sync (Admin + Normal User; PII stripped for User)
// -------------------------------------------------------------

app.get('/api/status', requireAuth, async (req, res) => {
  const siteId = typeof req.query.site === 'string' ? req.query.site.trim() : undefined;
  const status = await fetchCurrentStatus(false, siteId);
  await notificationService.evaluateOccupancy(status);
  res.json(sanitizeStatusForUser(status, req.authUser.role));
});

app.post('/api/status/sync', requireAuth, async (req, res) => {
  const siteId = typeof req.query.site === 'string' ? req.query.site.trim() : undefined;
  const status = await fetchCurrentStatus(true, siteId);
  await notificationService.evaluateOccupancy(status);
  res.json(sanitizeStatusForUser(status, req.authUser.role));
});

// -------------------------------------------------------------
// Admin-Only Mock Simulator & Passes
// -------------------------------------------------------------

app.patch('/api/mock/config', requireAdmin, async (req, res) => {
  const { totalSpots, simulateFull } = req.body || {};
  if (simulateFull === true) {
    mockTotalSpotsOverride = null;
    const base = await fetchCurrentStatus(false);
    mockTotalSpotsOverride = Math.max(1, base.occupiedByEmployees + base.reservedForVisitorsToday);
    reclaimedBonusSpots = 0;
  } else if (simulateFull === false) {
    mockTotalSpotsOverride = null;
  } else {
    if (typeof totalSpots !== 'number' || !Number.isFinite(totalSpots) || totalSpots < 1 || totalSpots > 200) {
      return res.status(400).json({ error: 'totalSpots must be a number between 1 and 200' });
    }
    mockTotalSpotsOverride = Math.round(totalSpots);
  }
  const status = await fetchCurrentStatus(false);
  await notificationService.evaluateOccupancy(status);
  res.json(status);
});

app.get('/api/passes', requireAdmin, async (req, res) => {
  const q = String(req.query.q || '').trim();
  const refresh = req.query.refresh === 'true';
  const siteId = typeof req.query.site === 'string' ? req.query.site.trim() : undefined;

  try {
    const data = await parkingReader.getPasses(q, refresh, siteId);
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
  const siteId = typeof req.query.site === 'string' ? req.query.site.trim() : undefined;

  try {
    const readerData = await parkingReader.getDetailedReservations(tab, q, refresh, siteId);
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

async function createReservationHelper({
  titular,
  guestEmail,
  matriculas,
  fechaInicio,
  fechaFin,
  observaciones,
  plazaAsignada,
  vehicleType,
  requestedBy,
  siteId,
}) {
  const plates = Array.isArray(matriculas) ? matriculas.filter(Boolean) : matriculas ? [matriculas] : [];
  const normalizedVehicleType = normalizeVehicleType(vehicleType);
  const startIso = fechaInicio || new Date().toISOString();
  const endIso = fechaFin || new Date(Date.now() + 86400000).toISOString();
  const currentStatus = await fetchCurrentStatus(false, siteId);

  const payload = {
    guestName: titular,
    guestEmail:
      guestEmail ||
      `${String(titular || 'guest').toLowerCase().replace(/[^a-z0-9]+/g, '.') || 'guest'}@guest.com`,
    licensePlate: plates[0] || 'N/A',
    vehicleType: normalizedVehicleType,
    startTime: startIso,
    endTime: endIso,
    requestedBy,
    notes: observaciones,
  };

  return executeStrictReservation({
    parkingReader,
    payload,
    siteId,
    currentStatus,
    fallbackSave: async () => {
      const slots = buildFallbackSlots(
        currentStatus.totalSpots,
        currentStatus.occupiedByEmployees,
        currentStatus.reservedForVisitorsToday
      );
      const freeSlot = slots.find(
        (s) => s.status === 'available' && (s.type || 'standard') === normalizedVehicleType
      );
      if (!freeSlot) {
        const label =
          normalizedVehicleType === 'electric'
            ? 'electric (EV)'
            : normalizedVehicleType === 'disabled'
              ? 'accessible (PMR)'
              : 'standard';
        const err = new Error(`No available ${label} parking slots at REWE Málaga TechPark PTA`);
        err.status = 409;
        err.code = 'PARKING_FULL';
        throw err;
      }
      const id = `res-${Date.now().toString(36)}`;
      const localCreated = {
        id,
        localizador: `REW-${id.slice(-4).toUpperCase()}`,
        titular,
        fechaInicio: startIso,
        fechaFin: endIso,
        plazaAsignada: plazaAsignada || freeSlot.code,
        vehicleType: normalizedVehicleType,
        matriculas: plates,
        fechaUso: null,
        observaciones,
        status: 'active',
      };
      await store.saveReservation(localCreated);
      return {
        id: localCreated.id,
        localizador: localCreated.localizador,
        guestName: localCreated.titular,
        startTime: localCreated.fechaInicio,
        endTime: localCreated.fechaFin,
        slotCode: localCreated.plazaAsignada,
        vehicleType: normalizedVehicleType,
      };
    },
  }).then((reservation) => ({
    id: reservation.id,
    localizador: reservation.localizador || `REW-${String(reservation.id).slice(-4).toUpperCase()}`,
    titular: reservation.guestName || titular,
    fechaInicio: reservation.startTime || startIso,
    fechaFin: reservation.endTime || endIso,
    plazaAsignada: plazaAsignada || reservation.slotCode,
    vehicleType: reservation.vehicleType || normalizedVehicleType,
    matriculas: plates.length > 0 ? plates : reservation.licensePlate ? [reservation.licensePlate] : [],
    fechaUso: null,
    observaciones,
    status: 'active',
  }));
}

async function createInviteHelper(
  { hostName, visitorName, startDate, durationDays, validDays, notes },
  baseUrlOverride,
  auditMeta = {}
) {
  const token = crypto.randomBytes(16).toString('base64url');
  const days = Math.min(Math.max(Number(durationDays || validDays) || 1, 1), 30);

  const start = startDate ? new Date(startDate) : new Date();
  const startIso = start.toISOString().split('T')[0];
  const end = new Date(start);
  end.setDate(end.getDate() + days - 1);
  const endIso = end.toISOString().split('T')[0];

  const baseUrl = process.env.APP_BASE_URL || baseUrlOverride || 'http://localhost:3000';
  const inviteUrl = `${baseUrl}/visit/${token}`;

  const invite = {
    token,
    hostName: hostName || 'REWE Employee',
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
  auditService.log(
    AUDIT_EVENTS.INVITE_CREATED,
    { tokenPrefix: invite.token.slice(0, 6), hostName: invite.hostName, durationDays: invite.durationDays },
    {
      actor: auditMeta.actor || invite.hostName || 'admin',
      role: auditMeta.role || 'admin',
      route: auditMeta.route || '/api/invites',
    }
  );
  return invite;
}

app.post('/api/reservations', requireAdmin, async (req, res) => {
  const { titular, matriculas, fechaInicio, fechaFin, observaciones, plazaAsignada, vehicleType } = req.body || {};
  const siteId = typeof req.query.site === 'string' ? req.query.site.trim() : undefined;
  try {
    const created = await createReservationHelper({
      titular,
      matriculas,
      fechaInicio,
      fechaFin,
      observaciones,
      plazaAsignada,
      vehicleType,
      requestedBy: req.authUser?.name || req.authUser?.email,
      siteId,
    });

    const status = await fetchCurrentStatus(false, siteId);
    await notificationService.evaluateOccupancy(status);
    auditService.log(
      AUDIT_EVENTS.RESERVATION_CREATED,
      {
        id: created.id,
        localizador: created.localizador,
        slotCode: created.plazaAsignada,
        vehicleType: created.vehicleType,
      },
      { actor: req.authUser?.email || 'admin', role: req.authUser?.role || 'admin', route: '/api/reservations' }
    );
    res.status(201).json({ reservation: created, status });
  } catch (error) {
    if (isStrictConflictError(error)) {
      const conflict = buildConflictHttpError(error);
      auditService.log(
        AUDIT_EVENTS.RESERVATION_BLOCKED_409,
        { code: conflict.code, reason: conflict.message, vehicleType: normalizeVehicleType(vehicleType) },
        { actor: req.authUser?.email || 'admin', role: req.authUser?.role || 'admin', route: '/api/reservations' }
      );
      return res.status(409).json({
        error: conflict.message,
        code: conflict.code,
        ...(conflict.details ? { details: conflict.details } : {}),
      });
    }
    res.status(error.status || 500).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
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
  const invite = await createInviteHelper(
    {
      hostName: hostName || req.authUser?.name || 'REWE Employee',
      visitorName,
      startDate,
      durationDays,
      validDays,
      notes,
    },
    `${req.protocol}://${req.get('host')}`,
    { actor: req.authUser?.email || 'admin', role: req.authUser?.role || 'admin', route: '/api/invites' }
  );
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

app.get('/api/notifications/preview', requireAuth, async (req, res) => {
  const event = typeof req.query.event === 'string' ? req.query.event.trim() : 'garage_full';
  const status = await fetchCurrentStatus(false);
  if (event === 'ev_turnaround_nudge' && typeof notificationService.buildEvTurnaroundNudge === 'function') {
    return res.json(
      notificationService.buildEvTurnaroundNudge({
        localizador: 'EV-DEMO-01',
        titular: 'Laura Martínez',
        slotCode: 'PTA-01',
      })
    );
  }
  const simulateFull = event !== 'spots_reopened' && req.query.simulateFull !== 'false';
  const preview =
    typeof notificationService.buildAdaptiveCardPreview === 'function'
      ? notificationService.buildAdaptiveCardPreview(event, status, simulateFull)
      : notificationService.getLastPreview(status);
  res.json(preview);
});

// -------------------------------------------------------------
// Agentic MCP Server (rewe-parking-mcp), No-Show Shield & Audit
// -------------------------------------------------------------

app.use(
  createMcpRouter({
    fetchCurrentStatus: (refresh, site) => fetchCurrentStatus(refresh, site),
    getSlots: (opts) => fetchSlotsWithSimulatorAwareness(opts),
    createInvite: (args, authUser) =>
      createInviteHelper(
        {
          hostName: args.hostName || authUser?.name || 'REWE Admin',
          visitorName: args.visitorName,
          startDate: args.startDate,
          durationDays: args.durationDays,
          notes: args.notes,
        },
        undefined,
        { actor: authUser?.email || 'admin', role: authUser?.role || 'admin', route: '/api/mcp' }
      ),
    createReservation: async (args, authUser) => {
      const created = await createReservationHelper({
        titular: args.guestName,
        guestEmail: args.guestEmail,
        matriculas: args.licensePlate ? [args.licensePlate] : [],
        fechaInicio: args.startTime,
        fechaFin: args.endTime,
        observaciones: args.notes,
        vehicleType: args.vehicleType,
        requestedBy: args.requestedBy || authUser?.name || authUser?.email,
      });
      const status = await fetchCurrentStatus(false);
      await notificationService.evaluateOccupancy(status);
      auditService.log(
        AUDIT_EVENTS.RESERVATION_CREATED,
        {
          id: created.id,
          localizador: created.localizador,
          slotCode: created.plazaAsignada,
          vehicleType: created.vehicleType,
          via: 'mcp',
        },
        { actor: authUser?.email || 'admin', role: authUser?.role || 'admin', route: '/api/mcp' }
      );
      return created;
    },
    triggerAlert: async ({ channel, simulateFull }) => {
      const status = await fetchCurrentStatus(false);
      return notificationService.sendTestAlert({ channel, simulateFull: Boolean(simulateFull) }, status);
    },
    auditService,
    requireAuth,
  })
);

app.use(
  createReclamationRouter({
    getReservations: async () => {
      const merged = new Map();
      const localList = await store.listReservations();
      for (const r of localList) merged.set(r.id, r);
      try {
        const data = await parkingReader.getDetailedReservations('today', '', false);
        if (Array.isArray(data?.reservations)) {
          for (const r of data.reservations) merged.set(r.id, r);
        }
      } catch {
        // Fallback to local store
      }
      return Array.from(merged.values());
    },
    getPasses: async () => {
      try {
        const data = await parkingReader.getPasses('', false);
        if (Array.isArray(data?.passes)) {
          return data.passes.filter((p) => !reclaimedPassIds.has(p.id));
        }
      } catch {
        // Fallback to mock passes
      }
      return mockPasses.filter((p) => !reclaimedPassIds.has(p.id));
    },
    releaseReservation: async (rawId) => {
      await store.deleteReservation(rawId);
      try {
        await parkingReader.cancelReservation(rawId);
      } catch {
        // Ignore if local-only
      }
    },
    releasePass: async (rawId) => {
      if (!reclaimedPassIds.has(rawId)) {
        reclaimedPassIds.add(rawId);
        reclaimedBonusSpots += 1;
      }
      const mockPass = mockPasses.find((p) => p.id === rawId);
      if (mockPass) {
        mockPass.estadoPresencia = 'Ausente';
      }
    },
    fetchCurrentStatus: (refresh) => fetchCurrentStatus(refresh),
    notificationService,
    auditService,
    requireAuth,
    requireAdmin,
  })
);

app.use(createAuditRouter(requireAdmin));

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

  const { visitorName, matriculas, email, vehicleType } = req.body || {};
  const normalizedVehicleType = normalizeVehicleType(vehicleType);
  try {
    const startTime = new Date(`${invite.startDate}T08:00:00Z`).toISOString();
    const endTime = new Date(`${invite.endDate}T20:00:00Z`).toISOString();
    const plates = Array.isArray(matriculas) ? matriculas.filter(Boolean) : [matriculas].filter(Boolean);

    const formattedReservation = await createReservationHelper({
      titular: visitorName || invite.visitorName || 'Visitante',
      guestEmail: email || 'visitor@external.com',
      matriculas: plates,
      fechaInicio: startTime,
      fechaFin: endTime,
      vehicleType: normalizedVehicleType,
      requestedBy: invite.hostName,
      observaciones: `Autoreserva mediante enlace de invitación (${invite.token})`,
    });

    invite.status = 'redeemed';
    invite.redeemedAt = new Date().toISOString();
    invite.reservationId = formattedReservation.id;
    invite.localizador = formattedReservation.localizador;
    invite.vehicleType = formattedReservation.vehicleType;
    invite.reservation = formattedReservation;
    await store.saveInvite(invite);

    const status = await fetchCurrentStatus(false);
    await notificationService.evaluateOccupancy(status);
    auditService.log(
      AUDIT_EVENTS.RESERVATION_CREATED,
      {
        id: formattedReservation.id,
        localizador: formattedReservation.localizador,
        slotCode: formattedReservation.plazaAsignada,
        vehicleType: formattedReservation.vehicleType,
        via: 'public-invite',
      },
      { actor: visitorName || invite.visitorName || 'visitor', role: 'visitor', route: '/api/public/invites/:token/reserve' }
    );

    res.status(201).json({
      reservation: formattedReservation,
      invite,
    });
  } catch (error) {
    if (isStrictConflictError(error)) {
      const conflict = buildConflictHttpError(error);
      auditService.log(
        AUDIT_EVENTS.RESERVATION_BLOCKED_409,
        { code: conflict.code, reason: conflict.message, vehicleType: normalizedVehicleType, via: 'public-invite' },
        { actor: visitorName || invite.visitorName || 'visitor', role: 'visitor', route: '/api/public/invites/:token/reserve' }
      );
      return res.status(409).json({
        error: conflict.message,
        code: conflict.code,
        ...(conflict.details ? { details: conflict.details } : {}),
      });
    }
    res.status(error.status || 500).json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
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
