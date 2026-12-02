const crypto = require('node:crypto');
const express = require('express');
const store = require('./store');

const MAX_AUDIT_ENTRIES = 200;
const AUDIT_COLLECTION = 'parking_audit_logs';

const AUDIT_EVENTS = Object.freeze({
  INVITE_CREATED: 'INVITE_CREATED',
  RESERVATION_CREATED: 'RESERVATION_CREATED',
  RESERVATION_BLOCKED_409: 'RESERVATION_BLOCKED_409',
  MCP_TOOL_CALLED: 'MCP_TOOL_CALLED',
  SPOT_RECLAIMED: 'SPOT_RECLAIMED',
  TEAMS_ALERT_DISPATCHED: 'TEAMS_ALERT_DISPATCHED',
  ROLE_SWITCHED: 'ROLE_SWITCHED',
  RECLAMATION_NUDGE_SENT: 'RECLAMATION_NUDGE_SENT',
  RECLAMATION_KEPT: 'RECLAMATION_KEPT',
});

const SENSITIVE_KEY_PATTERN = /^(password|smtpPassword|apiKey|secret|authorization|sessionSecret)$/i;

function sanitizeValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 4) return '[Truncated]';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeValue(val, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

class AuditService {
  constructor() {
    this.buffer = [];
  }

  isFirestoreActive() {
    if (process.env.FIRESTORE_ENABLED !== 'true') {
      return false;
    }
    return Boolean(store.getDb());
  }

  log(event, details = {}, meta = {}) {
    const cleanDetails =
      details && typeof details === 'object' && !Array.isArray(details)
        ? sanitizeValue(details)
        : { value: sanitizeValue(details) };

    const entry = {
      id: `audit-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
      timestamp: new Date().toISOString(),
      event: String(event || 'UNKNOWN_EVENT'),
      actor: meta.actor || cleanDetails.actor || 'system',
      role: meta.role || cleanDetails.role || null,
      route: meta.route || cleanDetails.route || null,
      details: cleanDetails,
    };

    const structuredLine = {
      severity: meta.severity || 'INFO',
      service: 'rewe-parking-webservice',
      ...entry,
    };
    console.log(JSON.stringify(structuredLine));

    this.buffer.unshift(entry);
    if (this.buffer.length > MAX_AUDIT_ENTRIES) {
      this.buffer.length = MAX_AUDIT_ENTRIES;
    }

    if (this.isFirestoreActive()) {
      const db = store.getDb();
      if (db) {
        Promise.resolve()
          .then(() => db.collection(AUDIT_COLLECTION).doc(entry.id).set(entry))
          .catch((err) => {
            if (typeof store.disableFirestoreOnError === 'function') {
              store.disableFirestoreOnError(err);
            }
          });
      }
    }

    return entry;
  }

  record(event, details = {}, meta = {}) {
    return this.log(event, details, meta);
  }

  async getLogs({ event, limit = 50 } = {}) {
    const normalizedEvent =
      typeof event === 'string' && event.trim() && event.trim().toUpperCase() !== 'ALL'
        ? event.trim()
        : null;
    const parsedLimit = Number(limit);
    const clampedLimit = Number.isFinite(parsedLimit)
      ? Math.min(MAX_AUDIT_ENTRIES, Math.max(1, Math.round(parsedLimit)))
      : 50;

    let combined = [...this.buffer];

    if (this.isFirestoreActive()) {
      const db = store.getDb();
      if (db) {
        try {
          const snap = await db
            .collection(AUDIT_COLLECTION)
            .orderBy('timestamp', 'desc')
            .limit(MAX_AUDIT_ENTRIES)
            .get();

          const byId = new Map();
          for (const item of combined) {
            byId.set(item.id, item);
          }
          for (const doc of snap.docs) {
            const data = doc.data();
            if (data && data.id && !byId.has(data.id)) {
              byId.set(data.id, data);
            }
          }
          combined = Array.from(byId.values()).sort((a, b) =>
            String(b.timestamp || '').localeCompare(String(a.timestamp || ''))
          );
        } catch (err) {
          if (typeof store.disableFirestoreOnError === 'function') {
            store.disableFirestoreOnError(err);
          }
        }
      }
    }

    const filtered = normalizedEvent
      ? combined.filter((entry) => entry.event === normalizedEvent)
      : combined;

    return {
      logs: filtered.slice(0, clampedLimit),
      total: filtered.length,
      firestoreActive: this.isFirestoreActive(),
    };
  }
}

const auditService = new AuditService();

function createAuditRouter(requireAdmin) {
  const router = express.Router();
  const adminGuard =
    typeof requireAdmin === 'function'
      ? requireAdmin
      : (_req, res) =>
          res.status(403).json({
            error: 'Admin privileges required for this operation.',
            code: 'FORBIDDEN',
          });

  router.get('/api/audit-logs', adminGuard, async (req, res) => {
    try {
      const event = typeof req.query.event === 'string' ? req.query.event : undefined;
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
      const result = await auditService.getLogs({ event, limit });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load audit logs',
        code: 'AUDIT_LOAD_FAILED',
      });
    }
  });

  return router;
}

module.exports = {
  AUDIT_EVENTS,
  AuditService,
  auditService,
  createAuditRouter,
};
